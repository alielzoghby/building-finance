import { sql, type Transaction } from 'kysely';
import { Money, dateInTimeZone } from '@bfm/domain';
import {
  ErrorCodes,
  type ClosingBlocker,
  type ClosingFiguresDto,
  type ClosingPreviewDto,
  type CloseMonthRequest,
  type ClosureDto,
} from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { AccountType, DB, MonthRow } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';
import { loadMonth, monthEnd, monthStart } from '../expenses/shared';
import { BUILDING_TZ, postEntries, today } from '../treasury/ledger';

const str = (m: Money) => Money.toDecimalString(m);
const neg = (m: Money) => Money.subtract(Money.zero, m);
type Executor = Database | Transaction<DB>;

const COLLECTION_TYPES = {
  current: ['DUES_CURRENT', 'DUES_ADVANCE'],
  arrears: ['DUES_ARREARS'],
  extra: ['EXTRA_CONTRIBUTION'],
} as const;

export interface LedgerRow {
  id: string;
  account: AccountType;
  type: string;
  direction: 'IN' | 'OUT';
  amount: Money;
  date: string; // calendar date of the movement (building timezone)
  reversesId: string | null;
  dueMonthId: string | null;
}

export async function loadLedger(db: Executor, buildingId: string): Promise<LedgerRow[]> {
  const rows = await db
    .selectFrom('treasury_transactions as t')
    .innerJoin('financial_accounts as a', 'a.id', 't.account_id')
    .select(['t.id', 'a.account_type', 't.transaction_type', 't.direction', 't.amount', 't.occurred_at', 't.reverses_transaction_id', 't.due_month_id'])
    .where('a.building_id', '=', buildingId)
    .execute();
  return rows.map((r) => ({
    id: r.id,
    account: r.account_type,
    type: r.transaction_type,
    direction: r.direction,
    amount: Money.parse(r.amount),
    date: dateInTimeZone(r.occurred_at, BUILDING_TZ),
    reversesId: r.reverses_transaction_id,
    dueMonthId: r.due_month_id,
  }));
}

function balance(rows: LedgerRow[], account: AccountType, pred: (r: LedgerRow) => boolean): Money {
  return Money.sum(rows.filter((r) => r.account === account && pred(r)).map((r) => (r.direction === 'IN' ? r.amount : neg(r.amount))));
}

/** Collections of a kind received during [start, end], net of their reversals made in the same period. */
function collected(rows: LedgerRow[], types: readonly string[], start: string, end: string): Money {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const inPeriod = (r: LedgerRow) => r.date >= start && r.date <= end;
  const plus = rows.filter((r) => inPeriod(r) && types.includes(r.type) && r.direction === 'IN').map((r) => r.amount);
  const minus = rows
    .filter((r) => inPeriod(r) && r.reversesId && types.includes(byId.get(r.reversesId)?.type ?? ''))
    .map((r) => r.amount);
  return Money.subtract(Money.sum(plus), Money.sum(minus));
}

/** Net amount borrowed from the Reserve for a month (loans minus their reversals). */
function reserveLoansOf(rows: LedgerRow[], monthId: string): Money {
  const loanIds = new Set(rows.filter((r) => r.type === 'RESERVE_LOAN' && r.account === 'OPERATING' && r.dueMonthId === monthId).map((r) => r.id));
  const lent = rows.filter((r) => loanIds.has(r.id)).map((r) => r.amount);
  const reversed = rows.filter((r) => r.reversesId && loanIds.has(r.reversesId)).map((r) => r.amount);
  return Money.max(Money.zero, Money.subtract(Money.sum(lent), Money.sum(reversed)));
}

async function figuresFor(db: Executor, buildingId: string, month: MonthRow) {
  const start = monthStart(month);
  const end = monthEnd(month);
  const ledger = await loadLedger(db, buildingId);

  const opOpening = balance(ledger, 'OPERATING', (r) => r.date < start);
  const opEnd = balance(ledger, 'OPERATING', (r) => r.date <= end);
  const resOpening = balance(ledger, 'RESERVE', (r) => r.date < start);
  const resEnd = balance(ledger, 'RESERVE', (r) => r.date <= end);
  const opNow = balance(ledger, 'OPERATING', () => true);
  const resNow = balance(ledger, 'RESERVE', () => true);

  const expenses = await db
    .selectFrom('monthly_expenses as e')
    .select([
      'e.id',
      'e.name',
      'e.total_amount',
      (eb) =>
        eb
          .selectFrom('expense_payments as p')
          .select((x) => x.fn.coalesce(x.fn.sum<string>('p.amount'), sql<string>`0`).as('s'))
          .whereRef('p.expense_id', '=', 'e.id')
          .where('p.status', '=', 'POSTED')
          .as('spent'),
    ])
    .where('e.accounting_month_id', '=', month.id)
    .where('e.approval_status', '=', 'APPROVED')
    .orderBy('e.created_at')
    .execute();
  const expenseLines = expenses.map((e) => {
    const budget = Money.parse(e.total_amount);
    const spent = Money.parse(e.spent ?? '0');
    const diff = Money.subtract(budget, spent);
    return {
      expenseId: e.id,
      name: e.name,
      budget,
      spent,
      saving: Money.max(Money.zero, diff),
      over: Money.max(Money.zero, neg(diff)),
    };
  });

  const dues = await db.selectFrom('v_person_monthly_dues').selectAll().where('accounting_month_id', '=', month.id).execute();
  const sum = (xs: Money[]) => Money.sum(xs);

  // Unspent budgets are savings (approved 2026-11-03), so nothing is held back as an obligation:
  // the surplus is the operating money left at the end of the month (never more than Operating holds now).
  const available = Money.max(Money.zero, Money.min(opEnd, opNow));
  // Reserve loans of this month (approved 2026-11-04) are repaid first; the rest is the surplus.
  // What cannot be repaid stays covered by the Reserve.
  const loans = reserveLoansOf(ledger, month.id);
  const loanRepayment = Money.min(loans, available);
  const surplus = Money.subtract(available, loanRepayment);
  const deficit = Money.max(Money.zero, neg(opEnd));

  const figures: ClosingFiguresDto = {
    operatingOpeningBalance: str(opOpening),
    operatingBalanceAtMonthEnd: str(opEnd),
    reserveOpeningBalance: str(resOpening),
    reserveBalanceAtMonthEnd: str(resEnd),
    totalExpensesApproved: str(sum(expenseLines.map((e) => e.budget))),
    totalExpensesSpent: str(sum(expenseLines.map((e) => e.spent))),
    budgetSavings: str(sum(expenseLines.map((e) => e.saving))),
    overBudget: str(sum(expenseLines.map((e) => e.over))),
    totalDues: str(sum(dues.map((d) => Money.parse(d.total_due)))),
    currentMonthCollections: str(collected(ledger, COLLECTION_TYPES.current, start, end)),
    arrearsCollections: str(collected(ledger, COLLECTION_TYPES.arrears, start, end)),
    extraContributions: str(collected(ledger, COLLECTION_TYPES.extra, start, end)),
    outstandingResidentDues: str(sum(dues.map((d) => Money.parse(d.remaining_amount)))),
    reserveLoans: str(loans),
    reserveLoanRepayment: str(loanRepayment),
    reserveLoanCovered: str(Money.subtract(loans, loanRepayment)),
    transferableSurplus: str(surplus),
    deficit: str(deficit),
  };
  return { figures, expenseLines, dues, opEnd, resEnd, opNow, resNow, surplus, deficit, loans, loanRepayment };
}

async function blockersFor(db: Executor, buildingId: string, month: MonthRow): Promise<ClosingBlocker[]> {
  const blockers: ClosingBlocker[] = [];
  if (month.status !== 'READY') blockers.push('NOT_READY');
  if (monthEnd(month) >= today()) blockers.push('NOT_ENDED');
  const previousOpen = await db
    .selectFrom('accounting_months')
    .select('id')
    .where('building_id', '=', buildingId)
    .where('period_type', '=', 'REGULAR')
    .where('status', '<>', 'CLOSED')
    .where((eb) => eb.or([eb('year', '<', month.year), eb.and([eb('year', '=', month.year), eb('month', '<', month.month)])]))
    .executeTakeFirst();
  if (previousOpen) blockers.push('PREVIOUS_NOT_CLOSED');
  const draft = await db
    .selectFrom('monthly_expenses')
    .select('id')
    .where('accounting_month_id', '=', month.id)
    .where('approval_status', '=', 'DRAFT')
    .executeTakeFirst();
  if (draft) blockers.push('HAS_DRAFTS');
  return blockers;
}

export async function getClosingPreview(db: Database, buildingId: string, monthId: string): Promise<ClosingPreviewDto> {
  const month = await loadMonth(db, buildingId, monthId);
  const f = await figuresFor(db, buildingId, month);
  const blockers = month.status === 'CLOSED' ? [] : await blockersFor(db, buildingId, month);
  return {
    monthId,
    year: month.year,
    month: month.month,
    status: month.status,
    canClose: month.status !== 'CLOSED' && blockers.length === 0,
    blockers,
    figures: f.figures,
    operatingNow: str(f.opNow),
    reserveNow: str(f.resNow),
    expenses: f.expenseLines.map((e) => ({
      expenseId: e.expenseId,
      name: e.name,
      budget: str(e.budget),
      spent: str(e.spent),
      saving: str(e.saving),
      over: str(e.over),
    })),
  };
}

/**
 * ADMIN: closes a READY month (USER_FLOWS §9). Surplus is never moved and deficit never covered
 * automatically — the request states both amounts explicitly (0 = rejected / not covered).
 */
export async function closeMonth(db: Database, me: CurrentUser, monthId: string, input: CloseMonthRequest) {
  await inTransaction(db, async (trx) => {
    await sql`SELECT id FROM buildings WHERE id = ${me.buildingId} FOR UPDATE`.execute(trx);
    const month = await loadMonth(trx, me.buildingId, monthId, 'update');
    if (month.status === 'CLOSED') throw Errors.conflict(ErrorCodes.MONTH_CANNOT_CLOSE, 'The month is already closed');
    const blockers = await blockersFor(trx, me.buildingId, month);
    if (blockers.length) throw Errors.unprocessable(ErrorCodes.MONTH_CANNOT_CLOSE, 'The month cannot be closed yet', { blockers });

    const f = await figuresFor(trx, me.buildingId, month);
    const transfer = Money.parse(input.surplusTransfer);
    const cover = Money.parse(input.deficitCover);
    if (transfer > f.surplus) {
      throw Errors.unprocessable(ErrorCodes.CLOSING_AMOUNT_INVALID, 'The surplus transfer is more than the transferable surplus', {
        max: str(f.surplus),
      });
    }
    if (cover > f.deficit) {
      throw Errors.unprocessable(ErrorCodes.CLOSING_AMOUNT_INVALID, 'The coverage is more than the deficit', { max: str(f.deficit) });
    }

    const label = `${month.year}-${String(month.month).padStart(2, '0')}`;
    // The decision belongs to the closed month: date it on the month's last day, so the next month's
    // opening balance already reflects it and the same money can never be transferred twice.
    const date = monthEnd(month);
    let loanGroup: string | null = null;
    if (f.loanRepayment > 0) {
      loanGroup = crypto.randomUUID();
      const base = {
        type: 'RESERVE_LOAN_REPAYMENT',
        amount: f.loanRepayment,
        sourceType: 'CLOSURE' as const,
        sourceId: monthId,
        description: `استرداد سحب من الحصالة ${label}`,
        date,
        dueMonthId: monthId,
        transferGroupId: loanGroup,
      };
      await postEntries(trx, me, [{ ...base, account: 'OPERATING', direction: 'OUT' }, { ...base, account: 'RESERVE', direction: 'IN' }], input);
    }
    let surplusGroup: string | null = null;
    let deficitGroup: string | null = null;
    if (transfer > 0) {
      surplusGroup = crypto.randomUUID();
      const base = { type: 'SURPLUS_TRANSFER', amount: transfer, sourceType: 'CLOSURE' as const, sourceId: monthId, description: `ترحيل فائض ${label}`, date, transferGroupId: surplusGroup };
      await postEntries(trx, me, [{ ...base, account: 'OPERATING', direction: 'OUT' }, { ...base, account: 'RESERVE', direction: 'IN' }], input);
    }
    if (cover > 0) {
      deficitGroup = crypto.randomUUID();
      const base = { type: 'DEFICIT_COVERAGE', amount: cover, sourceType: 'CLOSURE' as const, sourceId: monthId, description: `تغطية عجز ${label}`, date, transferGroupId: deficitGroup };
      await postEntries(trx, me, [{ ...base, account: 'RESERVE', direction: 'OUT' }, { ...base, account: 'OPERATING', direction: 'IN' }], input);
    }

    const decision = <T extends string>(amount: Money, done: Money, full: T, partial: T, none: T, na: T): T =>
      amount === 0 ? na : done === 0 ? none : done === amount ? full : partial;

    const closure = await trx
      .insertInto('monthly_closures')
      .values({
        accounting_month_id: monthId,
        operating_opening_balance: f.figures.operatingOpeningBalance,
        operating_closing_balance: str(Money.add(Money.subtract(Money.subtract(f.opEnd, f.loanRepayment), transfer), cover)),
        reserve_opening_balance: f.figures.reserveOpeningBalance,
        reserve_closing_balance: str(Money.subtract(Money.add(Money.add(f.resEnd, f.loanRepayment), transfer), cover)),
        reserve_loan_amount: str(f.loans),
        reserve_loan_repaid: str(f.loanRepayment),
        loan_repayment_group_id: loanGroup,
        total_expenses_approved: f.figures.totalExpensesApproved,
        total_expenses_spent: f.figures.totalExpensesSpent,
        budget_savings: f.figures.budgetSavings,
        over_budget: f.figures.overBudget,
        total_dues: f.figures.totalDues,
        current_month_collections: f.figures.currentMonthCollections,
        arrears_collections: f.figures.arrearsCollections,
        extra_contributions: f.figures.extraContributions,
        outstanding_resident_dues: f.figures.outstandingResidentDues,
        surplus_amount: str(f.surplus),
        surplus_transferred_amount: str(transfer),
        surplus_transfer_group_id: surplusGroup,
        deficit_amount: str(f.deficit),
        deficit_covered_amount: str(cover),
        deficit_transfer_group_id: deficitGroup,
        surplus_decision: decision(f.surplus, transfer, 'APPROVED', 'PARTIAL', 'REJECTED', 'NOT_APPLICABLE'),
        deficit_decision: decision(f.deficit, cover, 'COVERED', 'PARTIAL', 'NOT_COVERED', 'NOT_APPLICABLE'),
        notes: input.notes ?? null,
        closed_by: me.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (f.dues.length) {
      await trx
        .insertInto('monthly_closure_person_snapshots')
        .values(
          f.dues.map((d) => ({
            closure_id: closure.id,
            person_id: d.person_id,
            total_due: d.total_due,
            paid_amount: d.paid_amount,
            remaining_amount: d.remaining_amount,
          })),
        )
        .execute();
    }
    await trx.updateTable('accounting_months').set({ status: 'CLOSED', closed_at: new Date() }).where('id', '=', monthId).execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'accounting_month',
      entityId: monthId,
      action: 'CLOSE',
      newValues: { loans: str(f.loans), loanRepaid: str(f.loanRepayment), surplus: str(f.surplus), transferred: str(transfer), deficit: str(f.deficit), covered: str(cover) },
      reason: input.notes ?? null,
    });
  });
}

export async function getClosure(db: Database, buildingId: string, monthId: string): Promise<ClosureDto> {
  const month = await loadMonth(db, buildingId, monthId);
  const c = await db
    .selectFrom('monthly_closures as c')
    .leftJoin('app_users as u', 'u.id', 'c.closed_by')
    .selectAll('c')
    .select('u.full_name')
    .where('c.accounting_month_id', '=', monthId)
    .executeTakeFirst();
  if (!c) throw Errors.unprocessable(ErrorCodes.MONTH_NOT_CLOSED, 'The month is not closed');
  const persons = await db
    .selectFrom('monthly_closure_person_snapshots as s')
    .innerJoin('persons as p', 'p.id', 's.person_id')
    .select(['s.person_id', 'p.full_name', 's.total_due', 's.paid_amount', 's.remaining_amount'])
    .where('s.closure_id', '=', c.id)
    .orderBy('p.full_name')
    .execute();
  return {
    monthId,
    year: month.year,
    month: month.month,
    figures: {
      operatingOpeningBalance: c.operating_opening_balance,
      operatingBalanceAtMonthEnd: str(Money.subtract(Money.add(Money.add(Money.parse(c.operating_closing_balance), Money.parse(c.surplus_transferred_amount)), Money.parse(c.reserve_loan_repaid)), Money.parse(c.deficit_covered_amount))),
      reserveOpeningBalance: c.reserve_opening_balance,
      reserveBalanceAtMonthEnd: str(Money.add(Money.subtract(Money.subtract(Money.parse(c.reserve_closing_balance), Money.parse(c.surplus_transferred_amount)), Money.parse(c.reserve_loan_repaid)), Money.parse(c.deficit_covered_amount))),
      totalExpensesApproved: c.total_expenses_approved,
      totalExpensesSpent: c.total_expenses_spent,
      budgetSavings: c.budget_savings,
      overBudget: c.over_budget,
      totalDues: c.total_dues,
      currentMonthCollections: c.current_month_collections,
      arrearsCollections: c.arrears_collections,
      extraContributions: c.extra_contributions,
      outstandingResidentDues: c.outstanding_resident_dues,
      reserveLoans: c.reserve_loan_amount,
      reserveLoanRepayment: c.reserve_loan_repaid,
      reserveLoanCovered: str(Money.subtract(Money.parse(c.reserve_loan_amount), Money.parse(c.reserve_loan_repaid))),
      transferableSurplus: c.surplus_amount,
      deficit: c.deficit_amount,
    },
    operatingClosingBalance: c.operating_closing_balance,
    reserveClosingBalance: c.reserve_closing_balance,
    surplusTransferred: c.surplus_transferred_amount,
    deficitCovered: c.deficit_covered_amount,
    surplusDecision: c.surplus_decision,
    deficitDecision: c.deficit_decision,
    notes: c.notes,
    closedAt: c.closed_at.toISOString(),
    closedByName: c.full_name,
    persons: persons.map((p) => ({
      personId: p.person_id,
      personName: p.full_name,
      totalDue: p.total_due,
      paidAmount: p.paid_amount,
      remainingAmount: p.remaining_amount,
    })),
  };
}
