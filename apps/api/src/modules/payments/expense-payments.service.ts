import type { Transaction } from 'kysely';
import { Money } from '@bfm/domain';
import {
  ErrorCodes,
  type ExpensePaymentRequest,
  type ExpensePaymentsDto,
  type ReverseWithOverdraftRequest,
} from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { DB } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';
import { assertNotFuture, instantFor, postEntries, reverseEntriesOf, type LedgerEntry } from '../treasury/ledger';

const str = (m: Money) => Money.toDecimalString(m);

async function lockExpense(trx: Transaction<DB>, buildingId: string, expenseId: string) {
  const e = await trx
    .selectFrom('monthly_expenses as e')
    .innerJoin('accounting_months as m', 'm.id', 'e.accounting_month_id')
    .select(['e.id', 'e.name', 'e.total_amount', 'e.approval_status', 'm.id as month_id', 'm.year', 'm.month', 'm.status as month_status'])
    .where('e.id', '=', expenseId)
    .where('m.building_id', '=', buildingId)
    .forUpdate('e')
    .executeTakeFirst();
  if (!e) throw Errors.notFound('Expense');
  return e;
}

export async function postedPaidAmount(trx: Transaction<DB> | Database, expenseId: string): Promise<Money> {
  const r = await trx
    .selectFrom('expense_payments')
    .select((eb) => eb.fn.sum<string>('amount').as('paid'))
    .where('expense_id', '=', expenseId)
    .where('status', '=', 'POSTED')
    .executeTakeFirst();
  return Money.parse(r?.paid ?? '0');
}

/** Keeps monthly_expenses.payment_status in sync with the posted supplier payments. */
export async function syncPaymentStatus(trx: Transaction<DB>, expenseId: string) {
  const e = await trx.selectFrom('monthly_expenses').select('total_amount').where('id', '=', expenseId).executeTakeFirstOrThrow();
  const paid = await postedPaidAmount(trx, expenseId);
  const total = Money.parse(e.total_amount);
  const status = paid === 0 ? 'UNPAID' : paid >= total ? 'PAID' : 'PARTIAL';
  await trx.updateTable('monthly_expenses').set({ payment_status: status }).where('id', '=', expenseId).execute();
}

export async function getExpensePayments(db: Database, buildingId: string, expenseId: string): Promise<ExpensePaymentsDto> {
  const e = await db
    .selectFrom('monthly_expenses as e')
    .innerJoin('accounting_months as m', 'm.id', 'e.accounting_month_id')
    .select(['e.id', 'e.total_amount', 'e.payment_status'])
    .where('e.id', '=', expenseId)
    .where('m.building_id', '=', buildingId)
    .executeTakeFirst();
  if (!e) throw Errors.notFound('Expense');
  const payments = await db
    .selectFrom('expense_payments as ep')
    .leftJoin('persons as pr', 'pr.id', 'ep.paid_by_person_id')
    .selectAll('ep')
    .select('pr.full_name as paid_by_name')
    .where('ep.expense_id', '=', expenseId)
    .orderBy('ep.paid_at')
    .orderBy('ep.created_at')
    .execute();
  const sources = payments.length
    ? await db
        .selectFrom('treasury_transactions as t')
        .innerJoin('financial_accounts as a', 'a.id', 't.account_id')
        .select(['t.source_id', 'a.account_type', 't.amount', 't.transaction_type'])
        .where('t.source_type', '=', 'EXPENSE_PAYMENT')
        .where('t.direction', '=', 'OUT')
        .where('t.transaction_type', 'in', ['EXPENSE_PAYMENT', 'RESERVE_LOAN'])
        .where('t.reverses_transaction_id', 'is', null)
        .where('t.source_id', 'in', payments.map((p) => p.id))
        .execute()
    : [];
  const paid = await postedPaidAmount(db, expenseId);
  const diff = Money.subtract(Money.parse(e.total_amount), paid);
  return {
    expenseId,
    totalAmount: e.total_amount,
    paidAmount: str(paid),
    remainingToSupplier: str(Money.max(Money.zero, diff)),
    overBudget: str(Money.max(Money.zero, Money.subtract(Money.zero, diff))),
    paymentStatus: e.payment_status,
    payments: payments.map((p) => ({
      id: p.id,
      expenseId,
      amount: p.amount,
      paidAt: p.paid_at.toISOString(),
      method: p.payment_method,
      notes: p.notes,
      status: p.status,
      reversalReason: p.reversal_reason,
      sources: sourcesOf(sources.filter((s) => s.source_id === p.id)),
      funding: p.funding,
      paidByPersonId: p.paid_by_person_id,
      paidByName: p.paid_by_name,
      residentPaymentId: p.resident_payment_id,
      residentCreditAmount: p.resident_credit_amount,
    })),
  };
}

/** A loan-funded payment shows its Operating part net of the loan, and the loan as a Reserve source. */
function sourcesOf(rows: { account_type: 'OPERATING' | 'RESERVE'; amount: string; transaction_type: string }[]) {
  const loan = Money.sum(rows.filter((r) => r.transaction_type === 'RESERVE_LOAN').map((r) => Money.parse(r.amount)));
  const out: { account: 'OPERATING' | 'RESERVE'; amount: string; loan?: boolean }[] = [];
  for (const r of rows.filter((x) => x.transaction_type === 'EXPENSE_PAYMENT')) {
    const amount = r.account_type === 'OPERATING' ? Money.subtract(Money.parse(r.amount), loan) : Money.parse(r.amount);
    if (amount > 0) out.push({ account: r.account_type, amount: str(amount) });
  }
  if (loan > 0) out.push({ account: 'RESERVE', amount: str(loan), loan: true });
  return out;
}

/** Spending above the budget is allowed, but only when explicitly confirmed. */
export async function assertBudget(trx: Transaction<DB>, expenseId: string, total: string, amount: Money, confirmed?: boolean) {
  const paid = await postedPaidAmount(trx, expenseId);
  const after = Money.add(paid, amount);
  const budget = Money.parse(total);
  if (after > budget && !confirmed) {
    throw Errors.unprocessable(ErrorCodes.OVER_BUDGET_NOT_CONFIRMED, 'This spending goes above the expense budget; confirm explicitly', {
      budget: str(budget),
      spent: str(paid),
      after: str(after),
      over: str(Money.subtract(after, budget)),
    });
  }
}

/** Pays (part of) an approved expense from Operating, Reserve, or both (BRD v1.1 §8). */
export async function payExpense(db: Database, me: CurrentUser, expenseId: string, input: ExpensePaymentRequest): Promise<string> {
  assertNotFuture(input.paidDate);
  return inTransaction(db, async (trx) => {
    const e = await lockExpense(trx, me.buildingId, expenseId);
    if (e.approval_status !== 'APPROVED') {
      throw Errors.unprocessable(ErrorCodes.EXPENSE_NOT_APPROVED, 'Only an approved expense can be paid');
    }
    const amount = Money.sum(input.sources.map((s) => Money.parse(s.amount)));
    await assertBudget(trx, expenseId, e.total_amount, amount, input.confirmOverBudget);
    const row = await trx
      .insertInto('expense_payments')
      .values({
        expense_id: expenseId,
        amount: str(amount),
        paid_at: instantFor(input.paidDate),
        payment_method: input.method,
        notes: input.notes ?? null,
        created_by: me.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const base = { sourceType: 'EXPENSE_PAYMENT' as const, sourceId: row.id, date: input.paidDate };
    const loan = input.reserveAsLoan ? Money.parse(input.sources.find((s) => s.account === 'RESERVE')?.amount ?? '0') : Money.zero;
    const entries: LedgerEntry[] = [];
    if (loan > 0 && e.month_status === 'CLOSED') {
      throw Errors.unprocessable(ErrorCodes.MONTH_NOT_EDITABLE, 'A closed month cannot borrow from the Reserve');
    }
    if (loan > 0) {
      // Reserve → Operating as a loan to the expense's month, then everything is spent from Operating.
      const group = crypto.randomUUID();
      const label = `${e.month}/${e.year}`;
      const l = { ...base, type: 'RESERVE_LOAN', amount: loan, description: `سلفة من الحصالة لشهر ${label}: ${e.name}`, dueMonthId: e.month_id, transferGroupId: group };
      entries.push({ ...l, account: 'RESERVE', direction: 'OUT' }, { ...l, account: 'OPERATING', direction: 'IN' });
      entries.push({ ...base, account: 'OPERATING', type: 'EXPENSE_PAYMENT', direction: 'OUT', amount, description: `دفع مصروف: ${e.name}` });
    } else {
      for (const s of input.sources) {
        entries.push({ ...base, account: s.account, type: 'EXPENSE_PAYMENT', direction: 'OUT', amount: Money.parse(s.amount), description: `دفع مصروف: ${e.name}` });
      }
    }
    await postEntries(trx, me, entries, input);
    await syncPaymentStatus(trx, expenseId);
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'expense_payment',
      entityId: row.id,
      action: 'CREATE',
      newValues: { expenseId, ...input, amount: str(amount) },
    });
    return row.id;
  });
}

/** ADMIN: reverses a supplier payment; the money returns to the accounts it came from. */
export async function reverseExpensePayment(db: Database, me: CurrentUser, paymentId: string, input: ReverseWithOverdraftRequest) {
  await inTransaction(db, (trx) => reverseExpensePaymentIn(trx, me, paymentId, input, false));
}

/**
 * Reverses a supplier payment. A resident-funded one is reversed only together with the resident's
 * payment (its receipt), so `viaResidentPayment` must be true for those.
 */
export async function reverseExpensePaymentIn(
  trx: Transaction<DB>,
  me: CurrentUser,
  paymentId: string,
  input: ReverseWithOverdraftRequest,
  viaResidentPayment: boolean,
) {
  {
    const p = await trx
      .selectFrom('expense_payments as ep')
      .innerJoin('monthly_expenses as e', 'e.id', 'ep.expense_id')
      .innerJoin('accounting_months as m', 'm.id', 'e.accounting_month_id')
      .select(['ep.id', 'ep.expense_id', 'ep.status', 'ep.funding', 'e.name'])
      .where('ep.id', '=', paymentId)
      .where('m.building_id', '=', me.buildingId)
      .forUpdate('ep')
      .executeTakeFirst();
    if (!p) throw Errors.notFound('Expense payment');
    if (p.status !== 'POSTED') throw Errors.unprocessable(ErrorCodes.PAYMENT_NOT_POSTED, 'Payment is already reversed');
    if (p.funding === 'RESIDENT' && !viaResidentPayment) {
      throw Errors.unprocessable(ErrorCodes.USE_PAYMENT_REVERSAL, 'This was paid by a resident; reverse the resident receipt instead');
    }
    await lockExpense(trx, me.buildingId, p.expense_id);
    await reverseEntriesOf(trx, me, paymentId, ['EXPENSE_PAYMENT'], `عكس دفع مصروف: ${p.name} — ${input.reason}`, input);
    await trx
      .updateTable('expense_payments')
      .set({ status: 'REVERSED', reversed_at: new Date(), reversed_by: me.id, reversal_reason: input.reason })
      .where('id', '=', paymentId)
      .execute();
    await syncPaymentStatus(trx, p.expense_id);
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'expense_payment',
      entityId: paymentId,
      action: 'REVERSE',
      reason: input.reason,
    });
  }
}
