import type { Kysely, Transaction } from 'kysely';
import { AllocationError, Money, firstDayOfMonth, type AllocationApartment } from '@bfm/domain';
import { ErrorCodes } from '@bfm/contracts';
import type { DB, MonthRow } from '../../db/types';
import { Errors } from '../../platform/errors';

type Executor = Kysely<DB> | Transaction<DB>;

export const EDITABLE_MONTH_STATUSES = ['OPEN', 'ACTIVE'] as const;

export function monthStart(m: Pick<MonthRow, 'year' | 'month'>): string {
  return firstDayOfMonth(m.year, m.month);
}

export function monthEnd(m: Pick<MonthRow, 'year' | 'month'>): string {
  const last = new Date(Date.UTC(m.year, m.month, 0)).getUTCDate();
  return `${firstDayOfMonth(m.year, m.month).slice(0, 8)}${String(last).padStart(2, '0')}`;
}

/** Loads a month of the user's building. `lock`: 'share' for expense changes, 'update' for status changes. */
export async function loadMonth(
  db: Executor,
  buildingId: string,
  monthId: string,
  lock?: 'share' | 'update',
): Promise<MonthRow> {
  let q = db.selectFrom('accounting_months').selectAll().where('id', '=', monthId).where('building_id', '=', buildingId);
  if (lock === 'share') q = q.forShare();
  if (lock === 'update') q = q.forUpdate();
  const month = await q.executeTakeFirst();
  if (!month) throw Errors.notFound('Month');
  return month;
}

export function assertMonthEditable(month: MonthRow) {
  if (month.period_type !== 'REGULAR') {
    throw Errors.unprocessable(ErrorCodes.MONTH_NOT_EDITABLE, 'The opening period holds opening balances only');
  }
  if (!(EDITABLE_MONTH_STATUSES as readonly string[]).includes(month.status)) {
    throw Errors.unprocessable(
      ErrorCodes.MONTH_NOT_EDITABLE,
      `Month is ${month.status}; expenses can only change while the month is OPEN or ACTIVE`,
      { status: month.status },
    );
  }
}

/** Ensures all ids are persons of this building; returns their names. */
export async function loadPersons(db: Executor, buildingId: string, personIds: string[]): Promise<Map<string, string>> {
  if (personIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('persons')
    .select(['id', 'full_name'])
    .where('building_id', '=', buildingId)
    .where('id', 'in', personIds)
    .execute();
  const found = new Map(rows.map((r) => [r.id, r.full_name]));
  const missing = personIds.filter((id) => !found.has(id));
  if (missing.length) {
    throw Errors.unprocessable(ErrorCodes.UNKNOWN_PARTICIPANTS, 'Unknown participants', { personIds: missing });
  }
  return found;
}

/**
 * Apartments each person is responsible for on `date` (day 1 of the expense month),
 * counting ACTIVE apartments only (BRD v1.1 §3.3).
 */
export async function apartmentsOnDate(
  db: Executor,
  buildingId: string,
  personIds: string[],
  date: string,
): Promise<Map<string, AllocationApartment[]>> {
  const result = new Map<string, AllocationApartment[]>(personIds.map((id) => [id, []]));
  if (personIds.length === 0) return result;
  const rows = await db
    .selectFrom('apartment_assignments as aa')
    .innerJoin('apartments as a', 'a.id', 'aa.apartment_id')
    .select(['aa.person_id', 'a.id', 'a.apartment_number', 'a.sort_order'])
    .where('a.building_id', '=', buildingId)
    .where('a.status', '=', 'ACTIVE')
    .where('aa.person_id', 'in', personIds)
    .where('aa.valid_from', '<=', date)
    .where((eb) => eb.or([eb('aa.valid_to', 'is', null), eb('aa.valid_to', '>=', date)]))
    .execute();
  for (const r of rows) {
    result.get(r.person_id)!.push({ apartmentId: r.id, apartmentNumber: r.apartment_number, sortOrder: r.sort_order });
  }
  return result;
}

export interface MonthAssignment {
  personId: string;
  personName: string;
  apartmentId: string;
  apartmentNumber: string;
  sortOrder: number;
  /** Took a vacant apartment after day 1, within the late-join cutoff. */
  late: boolean;
}

/** The last day of `month` on which taking a VACANT apartment still counts for that month. */
export async function lateJoinCutoff(db: Executor, buildingId: string, month: Pick<MonthRow, 'year' | 'month'>): Promise<string> {
  const b = await db.selectFrom('buildings').select('late_join_cutoff_day').where('id', '=', buildingId).executeTakeFirstOrThrow();
  return `${monthStart(month).slice(0, 8)}${String(b.late_join_cutoff_day).padStart(2, '0')}`;
}

/**
 * Who is responsible for each ACTIVE apartment for a month (BRD v1.1 §3.3, late join approved 2026-11-04):
 *  - the person assigned on day 1; or
 *  - if the apartment was VACANT on day 1: the first person assigned to it on or before the cutoff day.
 * A hand-over between two persons after day 1 does not change the month (the day-1 person keeps it).
 */
export async function monthAssignments(
  db: Executor,
  buildingId: string,
  month: Pick<MonthRow, 'year' | 'month'>,
  personIds?: string[],
): Promise<MonthAssignment[]> {
  if (personIds && personIds.length === 0) return [];
  const day1 = monthStart(month);
  const cutoff = await lateJoinCutoff(db, buildingId, month);
  let q = db
    .selectFrom('apartment_assignments as aa')
    .innerJoin('apartments as a', 'a.id', 'aa.apartment_id')
    .innerJoin('persons as p', 'p.id', 'aa.person_id')
    .select(['aa.person_id', 'p.full_name', 'a.id as apartment_id', 'a.apartment_number', 'a.sort_order', 'aa.valid_from'])
    .where('a.building_id', '=', buildingId)
    .where('a.status', '=', 'ACTIVE')
    .where((eb) =>
      eb.or([
        // Responsible on day 1
        eb.and([eb('aa.valid_from', '<=', day1), eb.or([eb('aa.valid_to', 'is', null), eb('aa.valid_to', '>=', day1)])]),
        // Took a vacant apartment within the cutoff (the first such assignment only)
        eb.and([
          eb('aa.valid_from', '>', day1),
          eb('aa.valid_from', '<=', cutoff),
          eb.not(
            eb.exists(
              eb
                .selectFrom('apartment_assignments as o')
                .select('o.id')
                .whereRef('o.apartment_id', '=', 'aa.apartment_id')
                .where((x) =>
                  x.or([
                    x.and([x('o.valid_from', '<=', day1), x.or([x('o.valid_to', 'is', null), x('o.valid_to', '>=', day1)])]),
                    x.and([x('o.valid_from', '>', day1), x('o.valid_from', '<', x.ref('aa.valid_from'))]),
                  ]),
                ),
            ),
          ),
        ]),
      ]),
    );
  if (personIds) q = q.where('aa.person_id', 'in', personIds);
  const rows = await q.orderBy('p.full_name').orderBy('a.sort_order').execute();
  return rows.map((r) => ({
    personId: r.person_id,
    personName: r.full_name,
    apartmentId: r.apartment_id,
    apartmentNumber: r.apartment_number,
    sortOrder: r.sort_order,
    late: r.valid_from > day1,
  }));
}

/** Apartments each participant is responsible for in `month` (see monthAssignments). */
export async function apartmentsForMonth(
  db: Executor,
  buildingId: string,
  personIds: string[],
  month: Pick<MonthRow, 'year' | 'month'>,
): Promise<Map<string, AllocationApartment[]>> {
  const result = new Map<string, AllocationApartment[]>(personIds.map((id) => [id, []]));
  for (const r of await monthAssignments(db, buildingId, month, personIds)) {
    result.get(r.personId)!.push({ apartmentId: r.apartmentId, apartmentNumber: r.apartmentNumber, sortOrder: r.sortOrder });
  }
  return result;
}

/** Ensures apartment ids belong to this building. */
export async function assertApartmentsExist(db: Executor, buildingId: string, apartmentIds: string[]) {
  if (apartmentIds.length === 0) return;
  const rows = await db
    .selectFrom('apartments')
    .select('id')
    .where('building_id', '=', buildingId)
    .where('id', 'in', apartmentIds)
    .execute();
  if (rows.length !== new Set(apartmentIds).size) {
    throw Errors.validation([{ path: 'apartmentRates', message: 'unknown apartment' }]);
  }
}

export function allocationErrorToApp(err: unknown): never {
  if (err instanceof AllocationError) {
    throw Errors.unprocessable(ErrorCodes.ALLOCATION_INVALID, err.message, { reason: err.code, details: err.details });
  }
  throw err;
}

export const money = {
  parse: (s: string) => Money.parse(s),
  str: (m: Money) => Money.toDecimalString(m),
  /** Normalises a decimal string from the wire to the DB format ("12.5" → "12.50"). */
  normalize: (s: string) => Money.toDecimalString(Money.parse(s)),
};
