import type { Transaction } from 'kysely';
import { addDays } from '@bfm/domain';
import {
  ErrorCodes,
  type ApartmentDetailsDto,
  type ApartmentDto,
  type AssignApartmentRequest,
  type ChangeResponsibleRequest,
  type ChangeStatusRequest,
  type CreateApartmentRequest,
  type EndAssignmentRequest,
  type UpdateApartmentRequest,
} from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { ApartmentRow, DB } from '../../db/types';
import { diff, writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';
import { assignmentsCovering, toAssignmentDto } from './queries';

/** Default ordering for the rounding rule: numeric part of the apartment number ("12B" → 12). */
export function defaultSortOrder(apartmentNumber: string): number {
  const digits = /\d+/.exec(apartmentNumber)?.[0];
  return digits ? Math.min(Number(digits), 1_000_000) : 0;
}

function toDto(a: ApartmentRow, current: ApartmentDto['currentAssignment']): ApartmentDto {
  return {
    id: a.id,
    apartmentNumber: a.apartment_number,
    floorNumber: a.floor_number,
    sortOrder: a.sort_order,
    status: a.status,
    createdAt: a.created_at.toISOString(),
    currentAssignment: current,
  };
}

export async function listApartments(
  db: Database,
  buildingId: string,
  today: string,
  filter: { search?: string; status?: 'ACTIVE' | 'INACTIVE' },
): Promise<ApartmentDto[]> {
  let q = db.selectFrom('apartments').selectAll().where('building_id', '=', buildingId);
  if (filter.status) q = q.where('status', '=', filter.status);
  if (filter.search) {
    const term = `%${filter.search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    q = q.where('apartment_number', 'ilike', term);
  }
  const rows = await q.orderBy('sort_order').orderBy('apartment_number').execute();
  const current = await assignmentsCovering(db, rows.map((r) => r.id), today);
  return rows.map((r) => toDto(r, current.get(r.id) ?? null));
}

export async function getApartment(
  db: Database,
  buildingId: string,
  id: string,
  today: string,
): Promise<ApartmentDetailsDto> {
  const row = await db
    .selectFrom('apartments')
    .selectAll()
    .where('id', '=', id)
    .where('building_id', '=', buildingId)
    .executeTakeFirst();
  if (!row) throw Errors.notFound('Apartment');
  const history = await db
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
    .where('aa.apartment_id', '=', id)
    .orderBy('aa.valid_from', 'desc')
    .execute();
  const current = await assignmentsCovering(db, [id], today);
  return { ...toDto(row, current.get(id) ?? null), assignments: history.map(toAssignmentDto) };
}

async function requireActivePerson(trx: Transaction<DB>, buildingId: string, personId: string) {
  const person = await trx
    .selectFrom('persons')
    .select(['id', 'status'])
    .where('id', '=', personId)
    .where('building_id', '=', buildingId)
    .executeTakeFirst();
  if (!person) throw Errors.notFound('Person');
  if (person.status !== 'ACTIVE') {
    throw Errors.unprocessable(ErrorCodes.PERSON_INACTIVE, 'Person is inactive');
  }
}

async function lockApartment(trx: Transaction<DB>, buildingId: string, id: string): Promise<ApartmentRow> {
  const row = await trx
    .selectFrom('apartments')
    .selectAll()
    .where('id', '=', id)
    .where('building_id', '=', buildingId)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw Errors.notFound('Apartment');
  return row;
}

async function insertAssignment(
  trx: Transaction<DB>,
  me: CurrentUser,
  apartmentId: string,
  personId: string,
  validFrom: string,
  reason: string | null,
) {
  const created = await trx
    .insertInto('apartment_assignments')
    .values({ apartment_id: apartmentId, person_id: personId, valid_from: validFrom, valid_to: null, created_by: me.id })
    .returningAll()
    .executeTakeFirstOrThrow();
  await writeAudit(trx, {
    buildingId: me.buildingId,
    userId: me.id,
    entityType: 'apartment_assignment',
    entityId: created.id,
    action: 'CREATE',
    newValues: { apartmentId, personId, validFrom },
    reason,
  });
  return created;
}

export async function createApartment(db: Database, me: CurrentUser, input: CreateApartmentRequest): Promise<string> {
  return inTransaction(db, async (trx) => {
    const row = await trx
      .insertInto('apartments')
      .values({
        building_id: me.buildingId,
        apartment_number: input.apartmentNumber,
        floor_number: input.floorNumber,
        sort_order: input.sortOrder ?? defaultSortOrder(input.apartmentNumber),
        created_by: me.id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'apartment',
      entityId: row.id,
      action: 'CREATE',
      newValues: { apartmentNumber: row.apartment_number, floorNumber: row.floor_number, sortOrder: row.sort_order },
    });
    if (input.initialAssignment) {
      await requireActivePerson(trx, me.buildingId, input.initialAssignment.personId);
      await insertAssignment(trx, me, row.id, input.initialAssignment.personId, input.initialAssignment.validFrom, null);
    }
    return row.id;
  });
}

export async function updateApartment(db: Database, me: CurrentUser, id: string, input: UpdateApartmentRequest) {
  await inTransaction(db, async (trx) => {
    const before = await lockApartment(trx, me.buildingId, id);
    const changes = diff(before as unknown as Record<string, unknown>, {
      apartment_number: input.apartmentNumber,
      floor_number: input.floorNumber,
      sort_order: input.sortOrder,
    });
    if (!changes) return;
    await trx.updateTable('apartments').set(changes.new).where('id', '=', id).execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'apartment',
      entityId: id,
      action: 'UPDATE',
      oldValues: changes.old,
      newValues: changes.new,
    });
  });
}

export async function changeApartmentStatus(
  db: Database,
  me: CurrentUser,
  id: string,
  input: ChangeStatusRequest,
  today: string,
) {
  await inTransaction(db, async (trx) => {
    const before = await lockApartment(trx, me.buildingId, id);
    if (before.status === input.status) return;
    if (input.status === 'INACTIVE') {
      const open = await trx
        .selectFrom('apartment_assignments')
        .select('id')
        .where('apartment_id', '=', id)
        .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>=', today)]))
        .executeTakeFirst();
      if (open) {
        throw Errors.unprocessable(
          ErrorCodes.APARTMENT_HAS_OPEN_ASSIGNMENT,
          'End the current assignment before deactivating the apartment',
        );
      }
    }
    await trx.updateTable('apartments').set({ status: input.status }).where('id', '=', id).execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'apartment',
      entityId: id,
      action: 'STATUS_CHANGE',
      oldValues: { status: before.status },
      newValues: { status: input.status },
      reason: input.reason,
    });
  });
}

/** Assign a responsible person when the apartment has no open-ended assignment. */
export async function assignApartment(db: Database, me: CurrentUser, apartmentId: string, input: AssignApartmentRequest) {
  await inTransaction(db, async (trx) => {
    const apartment = await lockApartment(trx, me.buildingId, apartmentId);
    if (apartment.status !== 'ACTIVE') {
      throw Errors.unprocessable(ErrorCodes.APARTMENT_INACTIVE, 'Apartment is inactive');
    }
    await requireActivePerson(trx, me.buildingId, input.personId);
    // Overlaps with history are rejected by the EXCLUDE constraint.
    await insertAssignment(trx, me, apartmentId, input.personId, input.validFrom, null);
  });
}

/**
 * Change responsible person atomically: the open assignment ends the day before
 * `effectiveFrom`, and a new open assignment starts on `effectiveFrom`.
 * The previous assignment and all history stay intact.
 */
export async function changeResponsible(
  db: Database,
  me: CurrentUser,
  apartmentId: string,
  input: ChangeResponsibleRequest,
) {
  await inTransaction(db, async (trx) => {
    const apartment = await lockApartment(trx, me.buildingId, apartmentId);
    if (apartment.status !== 'ACTIVE') {
      throw Errors.unprocessable(ErrorCodes.APARTMENT_INACTIVE, 'Apartment is inactive');
    }
    const current = await trx
      .selectFrom('apartment_assignments')
      .selectAll()
      .where('apartment_id', '=', apartmentId)
      .where('valid_to', 'is', null)
      .executeTakeFirst();
    if (!current) {
      throw Errors.unprocessable(ErrorCodes.NO_CURRENT_ASSIGNMENT, 'Apartment has no current responsible person');
    }
    if (current.person_id === input.personId) {
      throw Errors.validation([{ path: 'personId', message: 'already the responsible person' }]);
    }
    if (input.effectiveFrom <= current.valid_from) {
      throw Errors.unprocessable(
        ErrorCodes.ASSIGNMENT_INVALID_DATES,
        'Effective date must be after the current assignment start date',
      );
    }
    await requireActivePerson(trx, me.buildingId, input.personId);

    const endDate = addDays(input.effectiveFrom, -1);
    await trx.updateTable('apartment_assignments').set({ valid_to: endDate }).where('id', '=', current.id).execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'apartment_assignment',
      entityId: current.id,
      action: 'UPDATE',
      oldValues: { validTo: null },
      newValues: { validTo: endDate },
      reason: input.reason,
    });
    await insertAssignment(trx, me, apartmentId, input.personId, input.effectiveFrom, input.reason);
  });
}

/** End the open assignment; the apartment has no responsible person after `validTo`. */
export async function endAssignment(db: Database, me: CurrentUser, apartmentId: string, input: EndAssignmentRequest) {
  await inTransaction(db, async (trx) => {
    await lockApartment(trx, me.buildingId, apartmentId);
    const current = await trx
      .selectFrom('apartment_assignments')
      .selectAll()
      .where('apartment_id', '=', apartmentId)
      .where('valid_to', 'is', null)
      .executeTakeFirst();
    if (!current) {
      throw Errors.unprocessable(ErrorCodes.NO_CURRENT_ASSIGNMENT, 'Apartment has no current responsible person');
    }
    // valid_to < valid_from is rejected by apartment_assignments_dates_chk.
    await trx.updateTable('apartment_assignments').set({ valid_to: input.validTo }).where('id', '=', current.id).execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'apartment_assignment',
      entityId: current.id,
      action: 'UPDATE',
      oldValues: { validTo: null },
      newValues: { validTo: input.validTo },
      reason: input.reason,
    });
  });
}
