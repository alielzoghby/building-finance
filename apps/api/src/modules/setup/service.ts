import { sql, type Transaction } from 'kysely';
import { ErrorCodes, type SetupStateDto, type UpdateAssignmentRequest } from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { DB } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';

/**
 * Setup mode (BRD v1.1 §3.4): while IN_SETUP, persons, apartments and assignments can be edited
 * freely and deleted without trace. Anything already used by a monthly expense cannot be deleted,
 * because expenses are never deleted.
 */

async function lockBuilding(trx: Transaction<DB>, buildingId: string, mode: 'share' | 'update') {
  let q = trx.selectFrom('buildings').selectAll().where('id', '=', buildingId);
  q = mode === 'share' ? q.forShare() : q.forUpdate();
  return q.executeTakeFirstOrThrow();
}

export async function assertInSetup(trx: Transaction<DB>, buildingId: string) {
  const b = await lockBuilding(trx, buildingId, 'share');
  if (b.setup_status !== 'IN_SETUP') {
    throw Errors.unprocessable(
      ErrorCodes.SETUP_COMPLETED,
      'This is only allowed in setup mode. Reopen setup from Settings (possible while no month exists).',
    );
  }
}

export async function getSetupState(db: Database, buildingId: string, today: string): Promise<SetupStateDto> {
  const b = await db.selectFrom('buildings').selectAll().where('id', '=', buildingId).executeTakeFirstOrThrow();
  const count = async (table: 'persons' | 'apartments' | 'expense_templates') =>
    Number(
      (
        await db
          .selectFrom(table)
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .where('building_id', '=', buildingId)
          .executeTakeFirstOrThrow()
      ).n,
    );
  const months = await db
    .selectFrom('accounting_months')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('building_id', '=', buildingId)
    .where('period_type', '=', 'REGULAR')
    .executeTakeFirstOrThrow();

  const covering = (eb: any) => eb.or([eb('aa.valid_to', 'is', null), eb('aa.valid_to', '>=', today)]);
  const apartmentsWithoutResponsible = await db
    .selectFrom('apartments as a')
    .select('a.apartment_number')
    .where('a.building_id', '=', buildingId)
    .where('a.status', '=', 'ACTIVE')
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('apartment_assignments as aa')
            .select('aa.id')
            .whereRef('aa.apartment_id', '=', 'a.id')
            .where('aa.valid_from', '<=', today)
            .where(covering),
        ),
      ),
    )
    .orderBy('a.sort_order')
    .execute();
  const personsWithoutApartments = await db
    .selectFrom('persons as p')
    .select('p.full_name')
    .where('p.building_id', '=', buildingId)
    .where('p.status', '=', 'ACTIVE')
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('apartment_assignments as aa')
            .select('aa.id')
            .whereRef('aa.person_id', '=', 'p.id')
            .where('aa.valid_from', '<=', today)
            .where(covering),
        ),
      ),
    )
    .orderBy('p.full_name')
    .execute();

  return {
    status: b.setup_status,
    completedAt: b.setup_completed_at?.toISOString() ?? null,
    canReopen: b.setup_status === 'COMPLETED' && Number(months.n) === 0,
    systemStartDate: b.system_start_date,
    canChangeStartDate: Number(months.n) === 0,
    checklist: {
      persons: await count('persons'),
      apartments: await count('apartments'),
      apartmentsWithoutResponsible: apartmentsWithoutResponsible.map((r) => r.apartment_number),
      personsWithoutApartments: personsWithoutApartments.map((r) => r.full_name),
      templates: await count('expense_templates'),
    },
  };
}

export async function completeSetup(db: Database, me: CurrentUser) {
  await inTransaction(db, async (trx) => {
    const b = await lockBuilding(trx, me.buildingId, 'update');
    if (b.setup_status === 'COMPLETED') {
      throw Errors.conflict(ErrorCodes.SETUP_ALREADY_COMPLETED, 'Setup is already completed');
    }
    await trx
      .updateTable('buildings')
      .set({ setup_status: 'COMPLETED', setup_completed_at: new Date(), setup_completed_by: me.id })
      .where('id', '=', me.buildingId)
      .execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'building',
      entityId: me.buildingId,
      action: 'STATUS_CHANGE',
      oldValues: { setupStatus: 'IN_SETUP' },
      newValues: { setupStatus: 'COMPLETED' },
    });
  });
}

export async function reopenSetup(db: Database, me: CurrentUser) {
  await inTransaction(db, async (trx) => {
    const b = await lockBuilding(trx, me.buildingId, 'update');
    if (b.setup_status === 'IN_SETUP') return;
    // Serialise with month creation (which locks the building row too).
    const month = await trx.selectFrom('accounting_months').select('id').where('building_id', '=', me.buildingId).where('period_type', '=', 'REGULAR').executeTakeFirst();
    if (month) {
      throw Errors.unprocessable(ErrorCodes.SETUP_CANNOT_REOPEN, 'Setup cannot be reopened after the first month was created');
    }
    await trx
      .updateTable('buildings')
      .set({ setup_status: 'IN_SETUP', setup_completed_at: null, setup_completed_by: null })
      .where('id', '=', me.buildingId)
      .execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'building',
      entityId: me.buildingId,
      action: 'STATUS_CHANGE',
      oldValues: { setupStatus: 'COMPLETED' },
      newValues: { setupStatus: 'IN_SETUP' },
    });
  });
}

/** Deletes assignments and their audit rows (setup mode only — the DB triggers enforce it too). */
async function purgeAssignments(trx: Transaction<DB>, assignmentIds: string[]) {
  if (assignmentIds.length === 0) return;
  await trx.deleteFrom('audit_logs').where('entity_type', '=', 'apartment_assignment').where('entity_id', 'in', assignmentIds).execute();
  await trx.deleteFrom('apartment_assignments').where('id', 'in', assignmentIds).execute();
}

export async function deletePerson(db: Database, me: CurrentUser, personId: string) {
  await inTransaction(db, async (trx) => {
    await assertInSetup(trx, me.buildingId);
    const person = await trx
      .selectFrom('persons')
      .select('id')
      .where('id', '=', personId)
      .where('building_id', '=', me.buildingId)
      .forUpdate()
      .executeTakeFirst();
    if (!person) throw Errors.notFound('Person');

    const used = await trx.selectFrom('expense_participants').select('id').where('person_id', '=', personId).executeTakeFirst();
    if (used) {
      throw Errors.unprocessable(ErrorCodes.PERSON_IN_USE, 'This person is used in monthly expenses and cannot be deleted');
    }
    // Adjustments (including opening balances) are never deleted, so a person with any cannot be deleted.
    const adjusted = await trx.selectFrom('due_adjustments').select('id').where('person_id', '=', personId).executeTakeFirst();
    if (adjusted) {
      throw Errors.unprocessable(ErrorCodes.PERSON_IN_USE, 'This person has due adjustments or an opening balance and cannot be deleted');
    }
    await trx.deleteFrom('expense_template_participants').where('person_id', '=', personId).execute();
    const assignments = await trx.selectFrom('apartment_assignments').select('id').where('person_id', '=', personId).execute();
    await purgeAssignments(trx, assignments.map((a) => a.id));
    await trx.deleteFrom('audit_logs').where('entity_type', '=', 'person').where('entity_id', '=', personId).execute();
    await trx.deleteFrom('persons').where('id', '=', personId).execute();
  });
}

export async function deleteApartment(db: Database, me: CurrentUser, apartmentId: string) {
  await inTransaction(db, async (trx) => {
    await assertInSetup(trx, me.buildingId);
    const apt = await trx
      .selectFrom('apartments')
      .select('id')
      .where('id', '=', apartmentId)
      .where('building_id', '=', me.buildingId)
      .forUpdate()
      .executeTakeFirst();
    if (!apt) throw Errors.notFound('Apartment');

    const used = await sql<{ x: number }>`
      SELECT 1 AS x FROM expense_allocations WHERE apartment_id = ${apartmentId}
      UNION ALL
      SELECT 1 FROM expense_apartment_rates WHERE apartment_id = ${apartmentId}
      LIMIT 1`.execute(trx);
    if (used.rows.length) {
      throw Errors.unprocessable(ErrorCodes.APARTMENT_IN_USE, 'This apartment is used in monthly expenses and cannot be deleted');
    }
    await trx.deleteFrom('expense_template_apartment_rates').where('apartment_id', '=', apartmentId).execute();
    const assignments = await trx.selectFrom('apartment_assignments').select('id').where('apartment_id', '=', apartmentId).execute();
    await purgeAssignments(trx, assignments.map((a) => a.id));
    await trx.deleteFrom('audit_logs').where('entity_type', '=', 'apartment').where('entity_id', '=', apartmentId).execute();
    await trx.deleteFrom('apartments').where('id', '=', apartmentId).execute();
  });
}

async function loadAssignment(trx: Transaction<DB>, buildingId: string, apartmentId: string, assignmentId: string) {
  const row = await trx
    .selectFrom('apartment_assignments as aa')
    .innerJoin('apartments as a', 'a.id', 'aa.apartment_id')
    .selectAll('aa')
    .where('aa.id', '=', assignmentId)
    .where('aa.apartment_id', '=', apartmentId)
    .where('a.building_id', '=', buildingId)
    .forUpdate('aa')
    .executeTakeFirst();
  if (!row) throw Errors.notFound('Assignment');
  return row;
}

export async function deleteAssignment(db: Database, me: CurrentUser, apartmentId: string, assignmentId: string) {
  await inTransaction(db, async (trx) => {
    await assertInSetup(trx, me.buildingId);
    await loadAssignment(trx, me.buildingId, apartmentId, assignmentId);
    await purgeAssignments(trx, [assignmentId]);
  });
}

/** Rewrites an assignment (person and both dates). Overlaps are still rejected by the EXCLUDE constraint. */
export async function updateAssignment(
  db: Database,
  me: CurrentUser,
  apartmentId: string,
  assignmentId: string,
  input: UpdateAssignmentRequest,
) {
  await inTransaction(db, async (trx) => {
    await assertInSetup(trx, me.buildingId);
    const before = await loadAssignment(trx, me.buildingId, apartmentId, assignmentId);
    const person = await trx
      .selectFrom('persons')
      .select(['id', 'status'])
      .where('id', '=', input.personId)
      .where('building_id', '=', me.buildingId)
      .executeTakeFirst();
    if (!person) throw Errors.notFound('Person');
    if (person.status !== 'ACTIVE') throw Errors.unprocessable(ErrorCodes.PERSON_INACTIVE, 'Person is inactive');

    await trx
      .updateTable('apartment_assignments')
      .set({ person_id: input.personId, valid_from: input.validFrom, valid_to: input.validTo })
      .where('id', '=', assignmentId)
      .execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'apartment_assignment',
      entityId: assignmentId,
      action: 'UPDATE',
      oldValues: { personId: before.person_id, validFrom: before.valid_from, validTo: before.valid_to },
      newValues: { ...input },
      reason: 'setup',
    });
  });
}
