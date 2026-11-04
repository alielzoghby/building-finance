import type { AssignmentDto, PersonApartmentRef } from '@bfm/contracts';
import type { Kysely, Transaction } from 'kysely';
import type { DB } from '../../db/types';

type Executor = Kysely<DB> | Transaction<DB>;

/** Assignments covering `date` (inclusive bounds), for the given apartments. */
export async function assignmentsCovering(
  db: Executor,
  apartmentIds: string[],
  date: string,
): Promise<Map<string, AssignmentDto>> {
  if (apartmentIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('apartment_assignments as aa')
    .innerJoin('persons as p', 'p.id', 'aa.person_id')
    .select([
      'aa.id',
      'aa.apartment_id',
      'aa.person_id',
      'p.full_name as person_name',
      'aa.valid_from',
      'aa.valid_to',
      'aa.created_at',
    ])
    .where('aa.apartment_id', 'in', apartmentIds)
    .where('aa.valid_from', '<=', date)
    .where((eb) => eb.or([eb('aa.valid_to', 'is', null), eb('aa.valid_to', '>=', date)]))
    .execute();
  return new Map(rows.map((r) => [r.apartment_id, toAssignmentDto(r)]));
}

/** Apartments each person is responsible for on `date`. */
export async function apartmentsOfPersonsOn(
  db: Executor,
  personIds: string[],
  date: string,
): Promise<Map<string, PersonApartmentRef[]>> {
  const result = new Map<string, PersonApartmentRef[]>();
  if (personIds.length === 0) return result;
  const rows = await db
    .selectFrom('apartment_assignments as aa')
    .innerJoin('apartments as a', 'a.id', 'aa.apartment_id')
    .select([
      'aa.person_id',
      'a.id as apartment_id',
      'a.apartment_number',
      'a.floor_number',
      'a.sort_order',
      'aa.valid_from',
      'aa.valid_to',
    ])
    .where('aa.person_id', 'in', personIds)
    .where('aa.valid_from', '<=', date)
    .where((eb) => eb.or([eb('aa.valid_to', 'is', null), eb('aa.valid_to', '>=', date)]))
    .orderBy('a.sort_order')
    .orderBy('a.apartment_number')
    .execute();
  for (const r of rows) {
    const list = result.get(r.person_id) ?? [];
    list.push({
      apartmentId: r.apartment_id,
      apartmentNumber: r.apartment_number,
      floorNumber: r.floor_number,
      validFrom: r.valid_from,
      validTo: r.valid_to,
    });
    result.set(r.person_id, list);
  }
  return result;
}

export function toAssignmentDto(r: {
  id: string;
  apartment_id: string;
  person_id: string;
  person_name: string;
  valid_from: string;
  valid_to: string | null;
  created_at: Date;
}): AssignmentDto {
  return {
    id: r.id,
    apartmentId: r.apartment_id,
    personId: r.person_id,
    personName: r.person_name,
    validFrom: r.valid_from,
    validTo: r.valid_to,
    createdAt: r.created_at.toISOString(),
  };
}
