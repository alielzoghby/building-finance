import type { Transaction } from 'kysely';
import type { ExpenseTemplateDto, ExpenseTemplateRequest } from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { DB, TemplateRow } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';
import { assertApartmentsExist, loadPersons, money } from './shared';

async function toDtos(db: Database, rows: TemplateRow[]): Promise<ExpenseTemplateDto[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const participants = await db
    .selectFrom('expense_template_participants as tp')
    .innerJoin('persons as p', 'p.id', 'tp.person_id')
    .select(['tp.template_id', 'tp.person_id', 'p.full_name'])
    .where('tp.template_id', 'in', ids)
    .orderBy('p.full_name')
    .execute();
  const rates = await db
    .selectFrom('expense_template_apartment_rates as r')
    .innerJoin('apartments as a', 'a.id', 'r.apartment_id')
    .select(['r.template_id', 'r.apartment_id', 'a.apartment_number', 'r.rate'])
    .where('r.template_id', 'in', ids)
    .orderBy('a.sort_order')
    .execute();
  return rows.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    supplierName: t.supplier_name,
    allocationMethod: t.allocation_method,
    defaultAmount: t.default_amount,
    uniformRate: t.uniform_rate,
    participants: participants
      .filter((p) => p.template_id === t.id)
      .map((p) => ({ personId: p.person_id, personName: p.full_name })),
    apartmentRates: rates
      .filter((r) => r.template_id === t.id)
      .map((r) => ({ apartmentId: r.apartment_id, apartmentNumber: r.apartment_number, rate: r.rate })),
    validFrom: t.valid_from,
    validTo: t.valid_to,
    isActive: t.is_active,
  }));
}

export async function listTemplates(db: Database, buildingId: string): Promise<ExpenseTemplateDto[]> {
  const rows = await db
    .selectFrom('expense_templates')
    .selectAll()
    .where('building_id', '=', buildingId)
    .orderBy('is_active', 'desc')
    .orderBy('name')
    .execute();
  return toDtos(db, rows);
}

export async function getTemplate(db: Database, buildingId: string, id: string): Promise<ExpenseTemplateDto> {
  const row = await db
    .selectFrom('expense_templates')
    .selectAll()
    .where('id', '=', id)
    .where('building_id', '=', buildingId)
    .executeTakeFirst();
  if (!row) throw Errors.notFound('Template');
  return (await toDtos(db, [row]))[0]!;
}

function columns(input: ExpenseTemplateRequest) {
  return {
    name: input.name,
    description: input.description ?? null,
    supplier_name: input.supplierName ?? null,
    allocation_method: input.allocationMethod,
    default_amount: input.allocationMethod === 'EQUAL_PER_APARTMENT' ? money.normalize(input.defaultAmount!) : null,
    uniform_rate: input.allocationMethod === 'PER_APARTMENT_RATE' ? money.normalize(input.uniformRate!) : null,
    valid_from: input.validFrom,
    valid_to: input.validTo ?? null,
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
  };
}

async function writeChildren(trx: Transaction<DB>, buildingId: string, templateId: string, input: ExpenseTemplateRequest) {
  await loadPersons(trx, buildingId, input.participantPersonIds);
  const rates = input.allocationMethod === 'CUSTOM_PER_APARTMENT' ? (input.apartmentRates ?? []) : [];
  await assertApartmentsExist(trx, buildingId, rates.map((r) => r.apartmentId));
  await trx.deleteFrom('expense_template_participants').where('template_id', '=', templateId).execute();
  await trx.deleteFrom('expense_template_apartment_rates').where('template_id', '=', templateId).execute();
  await trx
    .insertInto('expense_template_participants')
    .values(input.participantPersonIds.map((person_id) => ({ template_id: templateId, person_id })))
    .execute();
  if (rates.length) {
    await trx
      .insertInto('expense_template_apartment_rates')
      .values(rates.map((r) => ({ template_id: templateId, apartment_id: r.apartmentId, rate: money.normalize(r.rate) })))
      .execute();
  }
}

export async function createTemplate(db: Database, me: CurrentUser, input: ExpenseTemplateRequest): Promise<string> {
  return inTransaction(db, async (trx) => {
    const t = await trx
      .insertInto('expense_templates')
      .values({ building_id: me.buildingId, ...columns(input), created_by: me.id })
      .returning('id')
      .executeTakeFirstOrThrow();
    await writeChildren(trx, me.buildingId, t.id, input);
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'expense_template',
      entityId: t.id,
      action: 'CREATE',
      newValues: { ...input },
    });
    return t.id;
  });
}

/** Editing a template never touches monthly expenses already generated from it (BRD §4.1 rule 3). */
export async function updateTemplate(db: Database, me: CurrentUser, id: string, input: ExpenseTemplateRequest) {
  await inTransaction(db, async (trx) => {
    const before = await trx
      .selectFrom('expense_templates')
      .selectAll()
      .where('id', '=', id)
      .where('building_id', '=', me.buildingId)
      .forUpdate()
      .executeTakeFirst();
    if (!before) throw Errors.notFound('Template');
    await trx.updateTable('expense_templates').set(columns(input)).where('id', '=', id).execute();
    await writeChildren(trx, me.buildingId, id, input);
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'expense_template',
      entityId: id,
      action: 'UPDATE',
      oldValues: {
        name: before.name,
        method: before.allocation_method,
        defaultAmount: before.default_amount,
        uniformRate: before.uniform_rate,
        isActive: before.is_active,
        validTo: before.valid_to,
      },
      newValues: { ...input },
    });
  });
}
