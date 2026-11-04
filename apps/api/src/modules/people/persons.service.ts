import {
  ErrorCodes,
  type ChangeStatusRequest,
  type CreatePersonRequest,
  type PersonDto,
  type UpdatePersonRequest,
} from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { PersonRow } from '../../db/types';
import { diff, writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';
import { apartmentsOfPersonsOn } from './queries';

function toDto(p: PersonRow, currentApartments: PersonDto['currentApartments']): PersonDto {
  return {
    id: p.id,
    fullName: p.full_name,
    phone: p.phone,
    notes: p.notes,
    status: p.status,
    createdAt: p.created_at.toISOString(),
    currentApartments,
  };
}

export async function listPersons(
  db: Database,
  buildingId: string,
  today: string,
  filter: { search?: string; status?: 'ACTIVE' | 'INACTIVE' },
): Promise<PersonDto[]> {
  let q = db.selectFrom('persons').selectAll().where('building_id', '=', buildingId);
  if (filter.status) q = q.where('status', '=', filter.status);
  if (filter.search) {
    const term = `%${filter.search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    q = q.where((eb) => eb.or([eb('full_name', 'ilike', term), eb('phone', 'ilike', term)]));
  }
  const rows = await q.orderBy('full_name').execute();
  const apartments = await apartmentsOfPersonsOn(db, rows.map((r) => r.id), today);
  return rows.map((r) => toDto(r, apartments.get(r.id) ?? []));
}

export async function getPerson(db: Database, buildingId: string, id: string, today: string): Promise<PersonDto> {
  const row = await db
    .selectFrom('persons')
    .selectAll()
    .where('id', '=', id)
    .where('building_id', '=', buildingId)
    .executeTakeFirst();
  if (!row) throw Errors.notFound('Person');
  const apartments = await apartmentsOfPersonsOn(db, [id], today);
  return toDto(row, apartments.get(id) ?? []);
}

export async function createPerson(db: Database, me: CurrentUser, input: CreatePersonRequest): Promise<string> {
  return inTransaction(db, async (trx) => {
    const row = await trx
      .insertInto('persons')
      .values({
        building_id: me.buildingId,
        full_name: input.fullName,
        phone: input.phone ?? null,
        notes: input.notes ?? null,
        created_by: me.id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'person',
      entityId: row.id,
      action: 'CREATE',
      newValues: { fullName: row.full_name, phone: row.phone, notes: row.notes },
    });
    return row.id;
  });
}

export async function updatePerson(db: Database, me: CurrentUser, id: string, input: UpdatePersonRequest): Promise<void> {
  await inTransaction(db, async (trx) => {
    const before = await trx
      .selectFrom('persons')
      .selectAll()
      .where('id', '=', id)
      .where('building_id', '=', me.buildingId)
      .forUpdate()
      .executeTakeFirst();
    if (!before) throw Errors.notFound('Person');

    const patch = {
      full_name: input.fullName,
      phone: input.phone === undefined ? undefined : (input.phone ?? null),
      notes: input.notes === undefined ? undefined : (input.notes ?? null),
    };
    const changes = diff(before as unknown as Record<string, unknown>, patch);
    if (!changes) return;

    await trx.updateTable('persons').set(changes.new).where('id', '=', id).execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'person',
      entityId: id,
      action: 'UPDATE',
      oldValues: changes.old,
      newValues: changes.new,
    });
  });
}

/**
 * A person cannot be deactivated while responsible for an apartment today or in the future,
 * because they would still be charged for those apartments.
 */
export async function changePersonStatus(
  db: Database,
  me: CurrentUser,
  id: string,
  input: ChangeStatusRequest,
  today: string,
): Promise<void> {
  await inTransaction(db, async (trx) => {
    const before = await trx
      .selectFrom('persons')
      .selectAll()
      .where('id', '=', id)
      .where('building_id', '=', me.buildingId)
      .forUpdate()
      .executeTakeFirst();
    if (!before) throw Errors.notFound('Person');
    if (before.status === input.status) return;

    if (input.status === 'INACTIVE') {
      const open = await trx
        .selectFrom('apartment_assignments')
        .select('id')
        .where('person_id', '=', id)
        .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>=', today)]))
        .executeTakeFirst();
      if (open) {
        throw Errors.unprocessable(
          ErrorCodes.PERSON_HAS_OPEN_ASSIGNMENTS,
          'Person is still responsible for apartments; transfer or end the assignments first',
        );
      }
    }
    await trx.updateTable('persons').set({ status: input.status }).where('id', '=', id).execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'person',
      entityId: id,
      action: 'STATUS_CHANGE',
      oldValues: { status: before.status },
      newValues: { status: input.status },
      reason: input.reason,
    });
  });
}
