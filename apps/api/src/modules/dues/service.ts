import type { Transaction } from 'kysely';
import { Money } from '@bfm/domain';
import {
  ErrorCodes,
  type AdjustmentDto,
  type CreateAdjustmentRequest,
  type MonthDuesDto,
  type OpeningBalancesDto,
  type PersonStatementDto,
  type SetOpeningBalanceRequest,
  type ReallocationDto,
  type StatementMonthDto,
} from '@bfm/contracts';
import { rebalancePersons } from '../payments/reallocation';
import type { OverdraftInput } from '../treasury/ledger';
import type { Database } from '../../db/client';
import type { DB, MonthRow } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';
import { getBuilding, openingPeriodFor } from '../building/routes';
import { assertMonthEditable, loadMonth, loadPersons } from '../expenses/shared';

const m = {
  parse: (s: string | null | undefined) => Money.parse(s ?? '0'),
  str: (v: Money) => Money.toDecimalString(v),
  sum: (values: (string | null | undefined)[]) => Money.toDecimalString(Money.sum(values.map((v) => Money.parse(v ?? '0')))),
};

// ---------- Adjustments ----------

function adjustmentQuery(db: Database) {
  return db
    .selectFrom('due_adjustments as d')
    .innerJoin('persons as p', 'p.id', 'd.person_id')
    .innerJoin('accounting_months as am', 'am.id', 'd.accounting_month_id')
    .leftJoin('accounting_months as rm', 'rm.id', 'd.reference_month_id')
    .select([
      'd.id',
      'd.person_id',
      'p.full_name',
      'd.accounting_month_id',
      'am.year',
      'am.month',
      'am.period_type',
      'rm.year as ref_year',
      'rm.month as ref_month',
      'd.kind',
      'd.amount',
      'd.reason',
      'd.status',
      'd.reversal_reason',
      'd.created_at',
    ]);
}

type AdjustmentRow = Awaited<ReturnType<ReturnType<typeof adjustmentQuery>['execute']>>[number];

function toAdjustmentDto(r: AdjustmentRow): AdjustmentDto {
  return {
    id: r.id,
    personId: r.person_id,
    personName: r.full_name,
    monthId: r.accounting_month_id,
    monthYear: r.year,
    monthNumber: r.month,
    periodType: r.period_type,
    referenceMonth: r.ref_year !== null && r.ref_month !== null ? { year: r.ref_year, month: r.ref_month } : null,
    kind: r.kind,
    amount: r.amount,
    reason: r.reason,
    status: r.status,
    reversalReason: r.reversal_reason,
    createdAt: r.created_at.toISOString(),
  };
}

export async function getAdjustment(db: Database, buildingId: string, id: string): Promise<AdjustmentDto> {
  const row = await adjustmentQuery(db).where('d.id', '=', id).where('am.building_id', '=', buildingId).executeTakeFirst();
  if (!row) throw Errors.notFound('Adjustment');
  return toAdjustmentDto(row);
}

/** Regular-month adjustment (CORRECTION / OTHER). Negative totals are rejected at commit by the DB. */
export async function createAdjustment(
  db: Database,
  me: CurrentUser,
  input: CreateAdjustmentRequest,
): Promise<{ id: string; reallocations: ReallocationDto[] }> {
  return inTransaction(db, async (trx) => {
    const month = await loadMonth(trx, me.buildingId, input.monthId, 'share');
    assertMonthEditable(month);
    await loadPersons(trx, me.buildingId, [input.personId]);
    if (input.referenceMonthId) await loadMonth(trx, me.buildingId, input.referenceMonthId);
    const row = await trx
      .insertInto('due_adjustments')
      .values({
        person_id: input.personId,
        accounting_month_id: month.id,
        reference_month_id: input.referenceMonthId ?? null,
        kind: input.kind,
        amount: m.str(Money.parse(input.amount)),
        reason: input.reason,
        created_by: me.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'due_adjustment',
      entityId: row.id,
      action: 'CREATE',
      newValues: { ...input },
      reason: input.reason,
    });
    // A discount can leave the month over-paid → re-allocate the excess.
    const reallocations = Money.parse(input.amount) < 0 ? await rebalancePersons(trx, me, [input.personId], input.reason, input) : [];
    return { id: row.id, reallocations };
  });
}

/** POSTED → REVERSED (ADMIN). Rejected by the DB if it would make the due negative. */
export async function reverseAdjustment(
  db: Database,
  me: CurrentUser,
  id: string,
  reason: string,
  overdraft: OverdraftInput = {},
): Promise<ReallocationDto[]> {
  return inTransaction(db, async (trx) => {
    const adj = await trx
      .selectFrom('due_adjustments as d')
      .innerJoin('accounting_months as am', 'am.id', 'd.accounting_month_id')
      .selectAll('d')
      .where('d.id', '=', id)
      .where('am.building_id', '=', me.buildingId)
      .forUpdate('d')
      .executeTakeFirst();
    if (!adj) throw Errors.notFound('Adjustment');
    if (adj.status !== 'POSTED') {
      throw Errors.unprocessable(ErrorCodes.ADJUSTMENT_NOT_POSTED, 'Adjustment is already reversed');
    }
    const month = await loadMonth(trx, me.buildingId, adj.accounting_month_id, 'share');
    if (month.period_type === 'REGULAR') assertMonthEditable(month);
    await trx
      .updateTable('due_adjustments')
      .set({ status: 'REVERSED', reversed_at: new Date(), reversed_by: me.id, reversal_reason: reason })
      .where('id', '=', id)
      .execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'due_adjustment',
      entityId: id,
      action: 'REVERSE',
      oldValues: { status: 'POSTED', amount: adj.amount },
      newValues: { status: 'REVERSED' },
      reason,
    });
    // Reversing an increase lowers the due → re-allocate any excess payment.
    return Money.parse(adj.amount) > 0 ? rebalancePersons(trx, me, [adj.person_id], reason, overdraft) : [];
  });
}

// ---------- Opening balances ----------

/** Returns the OPENING period, creating it when `create` is true. */
async function openingPeriod(trx: Transaction<DB> | Database, buildingId: string, create: boolean): Promise<MonthRow | null> {
  const existing = await trx
    .selectFrom('accounting_months')
    .selectAll()
    .where('building_id', '=', buildingId)
    .where('period_type', '=', 'OPENING')
    .executeTakeFirst();
  if (existing || !create) return existing ?? null;
  const b = await getBuilding(trx, buildingId);
  const prev = openingPeriodFor(b.system_start_date);
  return trx
    .insertInto('accounting_months')
    .values({ building_id: buildingId, period_type: 'OPENING', year: prev.year, month: prev.month, status: 'ACTIVE' })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function getOpeningBalances(db: Database, buildingId: string): Promise<OpeningBalancesDto> {
  const b = await getBuilding(db, buildingId);
  const period = await openingPeriod(db, buildingId, false);
  const persons = await db
    .selectFrom('persons')
    .select(['id', 'full_name', 'status'])
    .where('building_id', '=', buildingId)
    .orderBy('full_name')
    .execute();
  const sums = period
    ? await db
        .selectFrom('due_adjustments')
        .select(['person_id', (eb) => eb.fn.sum<string>('amount').as('total')])
        .where('accounting_month_id', '=', period.id)
        .where('status', '=', 'POSTED')
        .groupBy('person_id')
        .execute()
    : [];
  const byPerson = new Map(sums.map((s) => [s.person_id, s.total]));
  const rows = persons.map((p) => ({
    personId: p.id,
    personName: p.full_name,
    status: p.status,
    amount: m.str(m.parse(byPerson.get(p.id))),
  }));
  return {
    period: period ? { year: period.year, month: period.month } : openingPeriodFor(b.system_start_date),
    reasonRequired: b.setup_status === 'COMPLETED',
    total: m.sum(rows.map((r) => r.amount)),
    persons: rows,
  };
}

/** Sets a person's opening balance to `amount` by posting the difference as an OPENING adjustment. */
export async function setOpeningBalance(
  db: Database,
  me: CurrentUser,
  personId: string,
  input: SetOpeningBalanceRequest,
): Promise<ReallocationDto[]> {
  return inTransaction(db, async (trx) => {
    const b = await trx.selectFrom('buildings').selectAll().where('id', '=', me.buildingId).forShare().executeTakeFirstOrThrow();
    if (b.setup_status === 'COMPLETED' && !input.reason) {
      throw Errors.unprocessable(ErrorCodes.REASON_REQUIRED, 'Changing an opening balance after setup requires a reason');
    }
    await loadPersons(trx, me.buildingId, [personId]);
    const period = (await openingPeriod(trx, me.buildingId, true))!;
    // Serialise concurrent changes for the same person.
    await trx.selectFrom('persons').select('id').where('id', '=', personId).forUpdate().execute();
    const current = await trx
      .selectFrom('due_adjustments')
      .select((eb) => eb.fn.sum<string>('amount').as('total'))
      .where('accounting_month_id', '=', period.id)
      .where('person_id', '=', personId)
      .where('status', '=', 'POSTED')
      .executeTakeFirst();
    const target = Money.parse(input.amount);
    const delta = Money.subtract(target, m.parse(current?.total));
    if (Money.isZero(delta)) return [];

    const reason = input.reason ?? 'رصيد افتتاحي';
    const row = await trx
      .insertInto('due_adjustments')
      .values({
        person_id: personId,
        accounting_month_id: period.id,
        kind: 'OPENING',
        amount: m.str(delta),
        reason,
        created_by: me.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'due_adjustment',
      entityId: row.id,
      action: 'CREATE',
      oldValues: { openingBalance: m.str(m.parse(current?.total)) },
      newValues: { openingBalance: m.str(target), delta: m.str(delta) },
      reason,
    });
    return delta < 0 ? rebalancePersons(trx, me, [personId], reason, input) : [];
  });
}

// ---------- Dues ----------

export async function getMonthDues(db: Database, buildingId: string, monthId: string): Promise<MonthDuesDto> {
  await loadMonth(db, buildingId, monthId);
  const rows = await db
    .selectFrom('v_person_monthly_dues as v')
    .innerJoin('persons as p', 'p.id', 'v.person_id')
    .selectAll('v')
    .select('p.full_name')
    .where('v.accounting_month_id', '=', monthId)
    .orderBy('p.full_name')
    .execute();
  const persons = rows.map((r) => ({
    personId: r.person_id,
    personName: r.full_name,
    expenseAmount: r.expense_amount,
    adjustmentAmount: r.adjustment_amount,
    totalDue: r.total_due,
    paidAmount: r.paid_amount,
    remainingAmount: r.remaining_amount,
  }));
  return {
    monthId,
    totals: {
      totalDue: m.sum(persons.map((p) => p.totalDue)),
      paidAmount: m.sum(persons.map((p) => p.paidAmount)),
      remainingAmount: m.sum(persons.map((p) => p.remainingAmount)),
    },
    persons,
  };
}

/** Full statement of a person: every month with dues, oldest first (opening period first). */
export async function getPersonStatement(db: Database, buildingId: string, personId: string): Promise<PersonStatementDto> {
  const names = await loadPersons(db, buildingId, [personId]);
  const dues = await db
    .selectFrom('v_person_monthly_dues as v')
    .innerJoin('accounting_months as am', 'am.id', 'v.accounting_month_id')
    .selectAll('v')
    .select(['am.year', 'am.month', 'am.period_type', 'am.status'])
    .where('v.person_id', '=', personId)
    .orderBy('am.year')
    .orderBy('am.month')
    .execute();
  const monthIds = dues.map((d) => d.accounting_month_id);

  const expenses = monthIds.length
    ? await db
        .selectFrom('expense_allocations as al')
        .innerJoin('monthly_expenses as me', 'me.id', 'al.expense_id')
        .select([
          'me.accounting_month_id',
          'me.id',
          'me.name',
          (eb) => eb.fn.count<string>('al.id').as('apartments'),
          (eb) => eb.fn.sum<string>('al.allocated_amount').as('amount'),
        ])
        .where('al.person_id', '=', personId)
        .where('me.approval_status', '=', 'APPROVED')
        .where('me.accounting_month_id', 'in', monthIds)
        .groupBy(['me.accounting_month_id', 'me.id', 'me.name'])
        .orderBy('me.name')
        .execute()
    : [];
  const adjustments = await adjustmentQuery(db)
    .where('d.person_id', '=', personId)
    .where('am.building_id', '=', buildingId)
    .orderBy('d.created_at')
    .execute();

  const months: StatementMonthDto[] = dues.map((d) => ({
    monthId: d.accounting_month_id,
    year: d.year,
    month: d.month,
    periodType: d.period_type,
    monthStatus: d.status,
    expenseAmount: d.expense_amount,
    adjustmentAmount: d.adjustment_amount,
    totalDue: d.total_due,
    paidAmount: d.paid_amount,
    remainingAmount: d.remaining_amount,
    expenses: expenses
      .filter((e) => e.accounting_month_id === d.accounting_month_id)
      .map((e) => ({ expenseId: e.id, name: e.name, apartmentCount: Number(e.apartments), amount: m.str(m.parse(e.amount)) })),
    adjustments: adjustments.filter((a) => a.accounting_month_id === d.accounting_month_id).map(toAdjustmentDto),
  }));

  const payments = await db
    .selectFrom('payments')
    .selectAll()
    .where('person_id', '=', personId)
    .where('building_id', '=', buildingId)
    .orderBy('received_at', 'desc')
    .orderBy('created_at', 'desc')
    .execute();
  const paymentAllocations = payments.length
    ? await db
        .selectFrom('payment_allocations as pa')
        .innerJoin('accounting_months as am', 'am.id', 'pa.accounting_month_id')
        .select(['pa.payment_id', 'am.year', 'am.month', 'am.period_type', 'pa.amount'])
        .where('pa.payment_id', 'in', payments.map((p) => p.id))
        .where('pa.status', '=', 'ACTIVE')
        .orderBy('am.period_type')
        .orderBy('am.year')
        .orderBy('am.month')
        .execute()
    : [];

  const opening = months.find((x) => x.periodType === 'OPENING');
  return {
    personId,
    personName: names.get(personId)!,
    summary: {
      totalDue: m.sum(months.map((x) => x.totalDue)),
      totalPaid: m.sum(months.map((x) => x.paidAmount)),
      outstanding: m.sum(months.map((x) => x.remainingAmount)),
      extraContributions: m.sum(payments.filter((p) => p.status === 'POSTED').map((p) => p.extra_contribution_amount)),
      openingBalance: opening?.totalDue ?? '0.00',
      residentCredit: m.str(
        m.parse(
          (await db.selectFrom('v_resident_credit_balances').select('balance').where('person_id', '=', personId).executeTakeFirst())
            ?.balance,
        ),
      ),
    },
    months,
    payments: payments.map((p) => ({
      id: p.id,
      receiptNumber: p.receipt_number,
      kind: p.kind,
      receivedAt: p.received_at.toISOString(),
      totalAmount: p.total_amount,
      extraContribution: p.extra_contribution_amount,
      creditAmount: p.credit_amount,
      method: p.payment_method,
      status: p.status,
      allocations: paymentAllocations
        .filter((a) => a.payment_id === p.id)
        .map((a) => ({ year: a.year, month: a.month, isOpening: a.period_type === 'OPENING', amount: a.amount })),
    })),
  };
}
