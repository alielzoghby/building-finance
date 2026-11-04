import { sql, type Transaction } from 'kysely';
import { Money, firstDayOfMonth, todayInTimeZone } from '@bfm/domain';
import { BUILDING_TZ } from '../treasury/ledger';
import {
  ErrorCodes,
  type ChangeMonthStatusRequest,
  type CreateMonthRequest,
  type GenerateRecurringResultDto,
  type MonthDto,
  type MonthParticipantOptionDto,
  type NextMonthDto,
} from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { DB, MonthRow } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';
import { getBuilding } from '../building/routes';
import { draftTotalFor } from './expenses.service';
import { apartmentsOnDate, assertMonthEditable, loadMonth, monthEnd, monthStart } from './shared';

async function toDtos(db: Database, months: MonthRow[]): Promise<MonthDto[]> {
  if (months.length === 0) return [];
  const stats = await db
    .selectFrom('monthly_expenses')
    .select([
      'accounting_month_id',
      'approval_status',
      (eb) => eb.fn.countAll<string>().as('n'),
      (eb) => eb.fn.sum<string>('total_amount').as('total'),
    ])
    .where('accounting_month_id', 'in', months.map((m) => m.id))
    .groupBy(['accounting_month_id', 'approval_status'])
    .execute();

  return months.map((m) => {
    const mine = stats.filter((s) => s.accounting_month_id === m.id);
    const count = (st: string) => Number(mine.find((s) => s.approval_status === st)?.n ?? 0);
    const approved = mine.find((s) => s.approval_status === 'APPROVED')?.total;
    return {
      id: m.id,
      year: m.year,
      month: m.month,
      periodType: m.period_type,
      status: m.status,
      openedAt: m.opened_at?.toISOString() ?? null,
      activatedAt: m.activated_at?.toISOString() ?? null,
      readyAt: m.ready_at?.toISOString() ?? null,
      closedAt: m.closed_at?.toISOString() ?? null,
      counts: { draft: count('DRAFT'), approved: count('APPROVED'), cancelled: count('CANCELLED'), reversed: count('REVERSED') },
      approvedTotal: Money.toDecimalString(approved ? Money.parse(approved) : Money.zero),
    };
  });
}

export async function listMonths(db: Database, buildingId: string): Promise<MonthDto[]> {
  const rows = await db
    .selectFrom('accounting_months')
    .selectAll()
    .where('building_id', '=', buildingId)
    .where('period_type', '=', 'REGULAR')
    .orderBy('year', 'desc')
    .orderBy('month', 'desc')
    .execute();
  return toDtos(db, rows);
}

export async function getMonthDto(db: Database, buildingId: string, id: string): Promise<MonthDto> {
  return (await toDtos(db, [await loadMonth(db, buildingId, id)]))[0]!;
}

/** The only month that can be created next: the system start month, then strictly the month after the latest. */
export async function nextMonth(db: Database, buildingId: string): Promise<NextMonthDto> {
  const ym = await nextYearMonth(db, buildingId);
  const startsOn = firstDayOfMonth(ym.year, ym.month);
  return { ...ym, startsOn, canCreate: startsOn <= todayInTimeZone(BUILDING_TZ) };
}

async function nextYearMonth(db: Database, buildingId: string): Promise<{ year: number; month: number }> {
  const latest = await db
    .selectFrom('accounting_months')
    .select(['year', 'month'])
    .where('building_id', '=', buildingId)
    .where('period_type', '=', 'REGULAR')
    .orderBy('year', 'desc')
    .orderBy('month', 'desc')
    .executeTakeFirst();
  if (!latest) {
    const b = await getBuilding(db, buildingId);
    return { year: Number(b.system_start_date.slice(0, 4)), month: Number(b.system_start_date.slice(5, 7)) };
  }
  return latest.month === 12 ? { year: latest.year + 1, month: 1 } : { year: latest.year, month: latest.month + 1 };
}

/** Creates the next month (OPEN) and generates its recurring expenses as DRAFTs, atomically. */
export async function createMonth(db: Database, me: CurrentUser, input: CreateMonthRequest): Promise<string> {
  return inTransaction(db, async (trx) => {
    // Serialise month creation per building.
    await sql`SELECT id FROM buildings WHERE id = ${me.buildingId} FOR UPDATE`.execute(trx);
    const expected = await nextYearMonth(trx, me.buildingId);
    if (expected.year !== input.year || expected.month !== input.month) {
      throw Errors.conflict(ErrorCodes.MONTH_NOT_NEXT, 'Months must be created in sequence', { expected });
    }
    // A month can be opened only once it has started (building timezone) — approved 2026-11-03.
    const startsOn = firstDayOfMonth(input.year, input.month);
    if (startsOn > todayInTimeZone(BUILDING_TZ)) {
      throw Errors.unprocessable(ErrorCodes.MONTH_NOT_STARTED, 'This month has not started yet', { startsOn });
    }
    const month = await trx
      .insertInto('accounting_months')
      .values({ building_id: me.buildingId, year: input.year, month: input.month, created_by: me.id })
      .returningAll()
      .executeTakeFirstOrThrow();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'accounting_month',
      entityId: month.id,
      action: 'CREATE',
      newValues: { year: month.year, month: month.month, status: month.status },
    });
    await generateRecurringIn(trx, me, month);
    return month.id;
  });
}

/**
 * Copies every active template valid in the month into a DRAFT monthly expense.
 * Already-generated templates are skipped (unique index on month + template), so this can be re-run safely.
 */
async function generateRecurringIn(
  trx: Transaction<DB>,
  me: CurrentUser,
  month: MonthRow,
): Promise<GenerateRecurringResultDto> {
  assertMonthEditable(month);
  const start = monthStart(month);
  const end = monthEnd(month);
  const templates = await trx
    .selectFrom('expense_templates')
    .selectAll()
    .where('building_id', '=', me.buildingId)
    .where('is_active', '=', true)
    .where('valid_from', '<=', end)
    .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>=', start)]))
    .orderBy('name')
    .execute();
  const existing = new Set(
    (
      await trx
        .selectFrom('monthly_expenses')
        .select('template_id')
        .where('accounting_month_id', '=', month.id)
        .where('template_id', 'is not', null)
        .execute()
    ).map((r) => r.template_id),
  );

  let created = 0;
  for (const t of templates) {
    if (existing.has(t.id)) continue;
    const participantIds = (
      await trx.selectFrom('expense_template_participants').select('person_id').where('template_id', '=', t.id).execute()
    ).map((r) => r.person_id);
    const rates = await trx
      .selectFrom('expense_template_apartment_rates')
      .select(['apartment_id', 'rate'])
      .where('template_id', '=', t.id)
      .execute();

    const apartments = await apartmentsOnDate(trx, me.buildingId, participantIds, start);
    const total = draftTotalFor(
      {
        method: t.allocation_method,
        totalAmount: t.default_amount,
        uniformRate: t.uniform_rate,
        rates: new Map(rates.map((r) => [r.apartment_id, r.rate])),
      },
      participantIds,
      apartments,
    );

    const expense = await trx
      .insertInto('monthly_expenses')
      .values({
        accounting_month_id: month.id,
        template_id: t.id,
        name: t.name,
        description: t.description,
        supplier_name: t.supplier_name,
        expense_type: 'RECURRING',
        allocation_method: t.allocation_method,
        total_amount: total,
        uniform_rate: t.uniform_rate,
        expense_date: start,
        created_by: me.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (participantIds.length) {
      await trx
        .insertInto('expense_participants')
        .values(participantIds.map((person_id) => ({ expense_id: expense.id, person_id, apartment_count: null, allocation_amount: null })))
        .execute();
    }
    if (rates.length) {
      await trx
        .insertInto('expense_apartment_rates')
        .values(rates.map((r) => ({ expense_id: expense.id, apartment_id: r.apartment_id, rate: r.rate })))
        .execute();
    }
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'monthly_expense',
      entityId: expense.id,
      action: 'CREATE',
      newValues: { generatedFromTemplate: t.id, name: t.name, total },
    });
    created++;
  }
  return { created, skipped: templates.length - created };
}

export async function generateRecurring(db: Database, me: CurrentUser, monthId: string): Promise<GenerateRecurringResultDto> {
  return inTransaction(db, async (trx) => {
    const month = await loadMonth(trx, me.buildingId, monthId, 'share');
    return generateRecurringIn(trx, me, month);
  });
}

/**
 * ADMIN: deletes the latest month when it holds no financial data (only DRAFT / CANCELLED expenses),
 * e.g. a month opened by mistake. Its drafts go with it; the deletion itself is audited.
 */
export async function deleteMonth(db: Database, me: CurrentUser, monthId: string) {
  await inTransaction(db, async (trx) => {
    // Same lock as month creation: no month can be created or deleted concurrently.
    await sql`SELECT id FROM buildings WHERE id = ${me.buildingId} FOR UPDATE`.execute(trx);
    const month = await loadMonth(trx, me.buildingId, monthId, 'update');
    if (month.period_type !== 'REGULAR' || !['OPEN', 'ACTIVE'].includes(month.status)) {
      throw Errors.unprocessable(ErrorCodes.MONTH_HAS_DATA, 'Only an OPEN or ACTIVE month can be deleted');
    }
    const latest = await nextYearMonth(trx, me.buildingId);
    const isLatest =
      (latest.month === 1 ? month.year === latest.year - 1 && month.month === 12 : month.year === latest.year && month.month === latest.month - 1);
    if (!isLatest) {
      throw Errors.unprocessable(ErrorCodes.MONTH_NOT_LATEST, 'Only the latest month can be deleted');
    }

    const blockers = await sql<{ n: number }>`
      SELECT (
        (SELECT count(*) FROM monthly_expenses WHERE accounting_month_id = ${monthId} AND approval_status NOT IN ('DRAFT', 'CANCELLED'))
      + (SELECT count(*) FROM payment_allocations WHERE accounting_month_id = ${monthId})
      + (SELECT count(*) FROM due_adjustments WHERE accounting_month_id = ${monthId} OR reference_month_id = ${monthId})
      + (SELECT count(*) FROM treasury_transactions WHERE accounting_month_id = ${monthId} OR due_month_id = ${monthId})
      )::int AS n`.execute(trx);
    if (blockers.rows[0]!.n > 0) {
      throw Errors.unprocessable(
        ErrorCodes.MONTH_HAS_DATA,
        'The month has approved expenses, payments, adjustments or treasury movements and cannot be deleted',
      );
    }

    const expenses = await trx.selectFrom('monthly_expenses').select(['id', 'name']).where('accounting_month_id', '=', monthId).execute();
    await sql`SELECT set_config('app.delete_month_id', ${monthId}, true)`.execute(trx);
    if (expenses.length) {
      const ids = expenses.map((e) => e.id);
      await trx.deleteFrom('expense_participants').where('expense_id', 'in', ids).execute();
      await trx.deleteFrom('expense_apartment_rates').where('expense_id', 'in', ids).execute();
      await trx.deleteFrom('monthly_expenses').where('id', 'in', ids).execute();
    }
    await trx.deleteFrom('accounting_months').where('id', '=', monthId).execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'accounting_month',
      entityId: monthId,
      action: 'STATUS_CHANGE',
      oldValues: { year: month.year, month: month.month, status: month.status, drafts: expenses.map((e) => e.name) },
      newValues: { deleted: true },
    });
  });
}

const allowedTransitions: Record<string, string[]> = {
  OPEN: ['ACTIVE'],
  ACTIVE: ['READY'],
  READY: ['ACTIVE'],
};

export async function changeMonthStatus(db: Database, me: CurrentUser, monthId: string, input: ChangeMonthStatusRequest) {
  await inTransaction(db, async (trx) => {
    const month = await loadMonth(trx, me.buildingId, monthId, 'update');
    if (!allowedTransitions[month.status]?.includes(input.status)) {
      throw Errors.unprocessable(
        ErrorCodes.INVALID_STATUS_TRANSITION,
        `Cannot change month status from ${month.status} to ${input.status}`,
      );
    }
    const now = new Date();
    await trx
      .updateTable('accounting_months')
      .set({
        status: input.status,
        ...(input.status === 'ACTIVE' && !month.activated_at ? { activated_at: now } : {}),
        ...(input.status === 'READY' ? { ready_at: now } : {}),
      })
      .where('id', '=', monthId)
      .execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'accounting_month',
      entityId: monthId,
      action: 'STATUS_CHANGE',
      oldValues: { status: month.status },
      newValues: { status: input.status },
    });
  });
}

/** Persons with at least one ACTIVE apartment on day 1 of the month — the selectable participants. */
export async function monthParticipantOptions(db: Database, buildingId: string, monthId: string): Promise<MonthParticipantOptionDto[]> {
  const month = await loadMonth(db, buildingId, monthId);
  const day1 = monthStart(month);
  const rows = await db
    .selectFrom('apartment_assignments as aa')
    .innerJoin('apartments as a', 'a.id', 'aa.apartment_id')
    .innerJoin('persons as p', 'p.id', 'aa.person_id')
    .select(['p.id as person_id', 'p.full_name', 'a.id as apartment_id', 'a.apartment_number', 'a.sort_order'])
    .where('a.building_id', '=', buildingId)
    .where('a.status', '=', 'ACTIVE')
    .where('aa.valid_from', '<=', day1)
    .where((eb) => eb.or([eb('aa.valid_to', 'is', null), eb('aa.valid_to', '>=', day1)]))
    .orderBy('p.full_name')
    .orderBy('a.sort_order')
    .execute();
  const byPerson = new Map<string, MonthParticipantOptionDto>();
  for (const r of rows) {
    const entry = byPerson.get(r.person_id) ?? { personId: r.person_id, personName: r.full_name, apartments: [] };
    entry.apartments.push({ apartmentId: r.apartment_id, apartmentNumber: r.apartment_number });
    byPerson.set(r.person_id, entry);
  }
  return [...byPerson.values()];
}
