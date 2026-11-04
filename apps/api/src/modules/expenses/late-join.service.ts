import { Money } from '@bfm/domain';
import { ErrorCodes, type LateJoinApplyRequest, type LateJoinDto, type LateJoinResultDto } from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { MonthRow } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';
import { rebalancePersons } from '../payments/reallocation';
import { recomputeApprovedExpense } from './expenses.service';
import { assertMonthEditable, monthAssignments, monthStart } from './shared';

/**
 * Late responsibility for a vacant apartment (approved 2026-11-04, BRD §3.3).
 * An apartment that was vacant on day 1 and got a responsible person on or before the cutoff day
 * counts for that month. Its expenses are NOT changed silently: this review lists the month's expenses
 * (those everybody shares are suggested) and the chosen ones are re-allocated; residents who already paid
 * more than their new due get the excess moved by the usual rule (oldest arrears, else extra contribution).
 */

async function findLateJoin(db: Database, buildingId: string, apartmentId: string) {
  const apt = await db
    .selectFrom('apartments')
    .select(['id', 'apartment_number'])
    .where('id', '=', apartmentId)
    .where('building_id', '=', buildingId)
    .executeTakeFirst();
  if (!apt) throw Errors.notFound('Apartment');
  const b = await db.selectFrom('buildings').select('late_join_cutoff_day').where('id', '=', buildingId).executeTakeFirstOrThrow();
  // Months that are still editable, newest first; the apartment's late join is in at most one of them in practice.
  const months = await db
    .selectFrom('accounting_months')
    .selectAll()
    .where('building_id', '=', buildingId)
    .where('period_type', '=', 'REGULAR')
    .where('status', 'in', ['OPEN', 'ACTIVE'])
    .orderBy('year', 'desc')
    .orderBy('month', 'desc')
    .execute();
  for (const m of months) {
    const all = await monthAssignments(db, buildingId, m);
    const mine = all.find((a) => a.apartmentId === apartmentId && a.late);
    if (mine) return { apt, cutoffDay: b.late_join_cutoff_day, month: m as MonthRow, joiner: mine, all };
  }
  return { apt, cutoffDay: b.late_join_cutoff_day, month: null, joiner: null, all: [] };
}

export async function getLateJoin(db: Database, buildingId: string, apartmentId: string): Promise<LateJoinDto> {
  const f = await findLateJoin(db, buildingId, apartmentId);
  const base: LateJoinDto = {
    applicable: false,
    pending: false,
    cutoffDay: f.cutoffDay,
    month: null,
    person: null,
    apartment: { id: f.apt.id, number: f.apt.apartment_number },
    expenses: [],
    templates: [],
  };
  if (!f.month || !f.joiner) return base;
  const joinerId = f.joiner.personId;
  // "Shared by everybody": every other person responsible this month is a participant.
  const others = new Set(f.all.filter((a) => a.personId !== joinerId).map((a) => a.personId));

  const expenses = await db
    .selectFrom('monthly_expenses')
    .select(['id', 'name', 'approval_status'])
    .where('accounting_month_id', '=', f.month.id)
    .where('approval_status', 'in', ['DRAFT', 'APPROVED'])
    .orderBy('created_at')
    .execute();
  const participants = expenses.length
    ? await db.selectFrom('expense_participants').select(['expense_id', 'person_id']).where('expense_id', 'in', expenses.map((e) => e.id)).execute()
    : [];
  const allocated = expenses.length
    ? new Set(
        (
          await db
            .selectFrom('expense_allocations')
            .select('expense_id')
            .where('apartment_id', '=', apartmentId)
            .where('expense_id', 'in', expenses.map((e) => e.id))
            .execute()
        ).map((r) => r.expense_id),
      )
    : new Set<string>();
  const sharedByAll = (ids: string[]) => {
    const set = new Set(ids);
    return others.size > 0 && [...others].every((p) => set.has(p));
  };

  const expenseItems = expenses.map((e) => {
    const ids = participants.filter((p) => p.expense_id === e.id).map((p) => p.person_id);
    const isParticipant = ids.includes(joinerId);
    // An approved expense includes the apartment only when its snapshot has it; a draft when the person participates.
    const included = e.approval_status === 'APPROVED' ? allocated.has(e.id) : isParticipant;
    return {
      expenseId: e.id,
      name: e.name,
      status: e.approval_status as 'DRAFT' | 'APPROVED',
      included,
      suggested: included || isParticipant || sharedByAll(ids),
    };
  });

  const templates = await db
    .selectFrom('expense_templates')
    .select(['id', 'name'])
    .where('building_id', '=', buildingId)
    .where('is_active', '=', true)
    .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>=', monthStart(f.month!))]))
    .orderBy('name')
    .execute();
  const tParticipants = templates.length
    ? await db.selectFrom('expense_template_participants').select(['template_id', 'person_id']).where('template_id', 'in', templates.map((t) => t.id)).execute()
    : [];
  const templateItems = templates.map((t) => {
    const ids = tParticipants.filter((p) => p.template_id === t.id).map((p) => p.person_id);
    const included = ids.includes(joinerId);
    return { templateId: t.id, name: t.name, included, suggested: included || sharedByAll(ids) };
  });

  return {
    ...base,
    applicable: true,
    pending: expenseItems.some((e) => e.suggested && !e.included) || templateItems.some((t) => t.suggested && !t.included),
    month: { id: f.month.id, year: f.month.year, month: f.month.month, status: f.month.status },
    person: { id: joinerId, name: f.joiner.personName },
    expenses: expenseItems,
    templates: templateItems,
  };
}

async function monthDues(db: Database, monthId: string) {
  const rows = await db
    .selectFrom('v_person_monthly_dues as v')
    .innerJoin('persons as p', 'p.id', 'v.person_id')
    .select(['v.person_id', 'p.full_name', 'v.total_due'])
    .where('v.accounting_month_id', '=', monthId)
    .execute();
  return new Map(rows.map((r) => [r.person_id, { name: r.full_name, due: Money.parse(r.total_due) }]));
}

/**
 * Adds the late responsible person to the chosen expenses (and recurring templates for the coming months)
 * and re-allocates the approved ones. Run with dryRun first to review the new dues.
 */
export async function applyLateJoin(
  db: Database,
  me: CurrentUser,
  apartmentId: string,
  input: LateJoinApplyRequest,
  dryRun: boolean,
): Promise<LateJoinResultDto> {
  return inTransaction(db, async (trx) => {
  const db = trx;
  const f = await findLateJoin(db, me.buildingId, apartmentId);
  if (!f.month || !f.joiner) {
    throw Errors.unprocessable(ErrorCodes.LATE_JOIN_NOT_APPLICABLE, 'This apartment has no late responsible person in an open month');
  }
  const month = f.month;
  assertMonthEditable(month);
  const personId = f.joiner.personId;

  const expenses = input.expenseIds.length
    ? await db
        .selectFrom('monthly_expenses')
        .select(['id', 'name', 'approval_status'])
        .where('id', 'in', input.expenseIds)
        .where('accounting_month_id', '=', month.id)
        .where('approval_status', 'in', ['DRAFT', 'APPROVED'])
        .execute()
    : [];
  if (expenses.length !== new Set(input.expenseIds).size) throw Errors.unprocessable(ErrorCodes.VALIDATION_FAILED, 'Unknown expenses for this month');
  const templates = input.templateIds.length
    ? await db.selectFrom('expense_templates').select(['id']).where('id', 'in', input.templateIds).where('building_id', '=', me.buildingId).execute()
    : [];
  if (templates.length !== new Set(input.templateIds).size) throw Errors.unprocessable(ErrorCodes.VALIDATION_FAILED, 'Unknown templates');

  const before = await monthDues(db, month.id);
  const affected = new Set<string>([personId]);
  for (const e of expenses) {
    const exists = await db.selectFrom('expense_participants').select('id').where('expense_id', '=', e.id).where('person_id', '=', personId).executeTakeFirst();
    if (!exists) await db.insertInto('expense_participants').values({ expense_id: e.id, person_id: personId }).execute();
    if (e.approval_status === 'APPROVED') {
      for (const p of await db.selectFrom('expense_participants').select('person_id').where('expense_id', '=', e.id).execute()) affected.add(p.person_id);
      await recomputeApprovedExpense(trx, me.buildingId, e.id, month);
    }
  }
  for (const t of templates) {
    const exists = await db.selectFrom('expense_template_participants').select('id').where('template_id', '=', t.id).where('person_id', '=', personId).executeTakeFirst();
    if (!exists) await db.insertInto('expense_template_participants').values({ template_id: t.id, person_id: personId }).execute();
  }
  const label = `${month.month}/${month.year}`;
  const reallocations = await rebalancePersons(trx, me, [...affected], `استلام شقة ${f.apt.apartment_number} في شهر ${label}`);
  const after = await monthDues(db, month.id);

  const changes: LateJoinResultDto['changes'] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const b = before.get(id)?.due ?? Money.zero;
    const a = after.get(id)?.due ?? Money.zero;
    if (a !== b) changes.push({ personId: id, personName: (after.get(id) ?? before.get(id))!.name, before: Money.toDecimalString(b), after: Money.toDecimalString(a) });
  }
  changes.sort((x, y) => (x.personId === personId ? -1 : y.personId === personId ? 1 : x.personName.localeCompare(y.personName, 'ar')));

  if (!dryRun) {
    await writeAudit(db, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'apartment',
      entityId: apartmentId,
      action: 'UPDATE',
      newValues: { lateJoin: { monthId: month.id, personId, expenseIds: input.expenseIds, templateIds: input.templateIds } },
      reason: `استلام متأخر لشقة فاضية (لحد يوم ${f.cutoffDay})`,
    });
  }
  return { dryRun, changes, reallocations };
  });
}
