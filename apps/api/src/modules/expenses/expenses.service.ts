import { sql, type Transaction } from 'kysely';
import {
  AllocationError,
  Money,
  allocateExpense,
  type AllocationApartment,
  type AllocationInput,
  type AllocationResult,
} from '@bfm/domain';
import {
  ErrorCodes,
  type AllocationMethodValue,
  type BulkApproveResultDto,
  type CreateExpenseRequest,
  type ExpenseDto,
  type ExpensePreviewDto,
  type ExpenseSummaryDto,
  type UpdateExpenseRequest,
} from '@bfm/contracts';
import type { ReallocationDto } from '@bfm/contracts';
import type { Database } from '../../db/client';
import { postedPaidAmount, syncPaymentStatus } from '../payments/expense-payments.service';
import { rebalancePersons } from '../payments/reallocation';
import type { OverdraftInput } from '../treasury/ledger';
import type { DB, ExpenseRow } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { AppError, Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';
import {
  allocationErrorToApp,
  apartmentsForMonth,
  assertApartmentsExist,
  assertMonthEditable,
  loadMonth,
  loadPersons,
  money,
  monthStart,
} from './shared';

// ---------- Allocation from a stored definition ----------

export interface StoredDefinition {
  method: AllocationMethodValue;
  /** EQUAL: the entered total. */
  totalAmount: string | null;
  uniformRate: string | null;
  /** CUSTOM: apartmentId → rate (decimal strings). */
  rates: Map<string, string>;
}

function toAllocationInput(
  def: StoredDefinition,
  participantIds: string[],
  apartments: Map<string, AllocationApartment[]>,
): AllocationInput {
  const participants = participantIds.map((personId) => ({ personId, apartments: apartments.get(personId) ?? [] }));
  switch (def.method) {
    case 'EQUAL_PER_APARTMENT':
      return { method: def.method, totalAmount: Money.parse(def.totalAmount ?? '0'), participants };
    case 'PER_APARTMENT_RATE':
      return { method: def.method, uniformRate: Money.parse(def.uniformRate ?? '0'), participants };
    case 'CUSTOM_PER_APARTMENT':
      return {
        method: def.method,
        apartmentRates: new Map([...def.rates].map(([k, v]) => [k, Money.parse(v)])),
        participants,
      };
  }
}

/**
 * Total stored on a DRAFT: the entered total for EQUAL, otherwise the computed total
 * with today's data (best effort — the real total is fixed at approval).
 */
export function draftTotalFor(
  def: StoredDefinition,
  participantIds: string[],
  apartments: Map<string, AllocationApartment[]>,
): string {
  if (def.method === 'EQUAL_PER_APARTMENT') return money.normalize(def.totalAmount ?? '0');
  try {
    return money.str(allocateExpense(toAllocationInput(def, participantIds, apartments)).total);
  } catch (err) {
    if (!(err instanceof AllocationError)) throw err;
    if (def.method === 'CUSTOM_PER_APARTMENT') {
      const partial = [...apartments.values()]
        .flat()
        .map((a) => def.rates.get(a.apartmentId))
        .filter((r): r is string => r !== undefined)
        .map(Money.parse);
      return money.str(Money.sum(partial));
    }
    return '0.00';
  }
}

async function loadDefinition(db: Database | Transaction<DB>, e: ExpenseRow) {
  const participantIds = (
    await db.selectFrom('expense_participants').select('person_id').where('expense_id', '=', e.id).execute()
  ).map((r) => r.person_id);
  const rates = await db
    .selectFrom('expense_apartment_rates')
    .select(['apartment_id', 'rate'])
    .where('expense_id', '=', e.id)
    .execute();
  const def: StoredDefinition = {
    method: e.allocation_method,
    totalAmount: e.total_amount,
    uniformRate: e.uniform_rate,
    rates: new Map(rates.map((r) => [r.apartment_id, r.rate])),
  };
  return { def, participantIds };
}

async function computeAllocation(
  db: Database | Transaction<DB>,
  buildingId: string,
  e: ExpenseRow,
  month: { year: number; month: number },
): Promise<AllocationResult> {
  const { def, participantIds } = await loadDefinition(db, e);
  const apartments = await apartmentsForMonth(db, buildingId, participantIds, month);
  try {
    return allocateExpense(toAllocationInput(def, participantIds, apartments));
  } catch (err) {
    return allocationErrorToApp(err);
  }
}

// ---------- Loading ----------

async function lockExpense(trx: Transaction<DB>, buildingId: string, id: string): Promise<ExpenseRow> {
  const row = await trx
    .selectFrom('monthly_expenses as e')
    .innerJoin('accounting_months as m', 'm.id', 'e.accounting_month_id')
    .selectAll('e')
    .where('e.id', '=', id)
    .where('m.building_id', '=', buildingId)
    .forUpdate('e')
    .executeTakeFirst();
  if (!row) throw Errors.notFound('Expense');
  return row;
}

export async function getExpense(db: Database, buildingId: string, id: string): Promise<ExpenseDto> {
  const e = await db
    .selectFrom('monthly_expenses as e')
    .innerJoin('accounting_months as m', 'm.id', 'e.accounting_month_id')
    .selectAll('e')
    .select(['m.year as m_year', 'm.month as m_month', 'm.status as m_status'])
    .where('e.id', '=', id)
    .where('m.building_id', '=', buildingId)
    .executeTakeFirst();
  if (!e) throw Errors.notFound('Expense');

  const participants = await db
    .selectFrom('expense_participants as ep')
    .innerJoin('persons as p', 'p.id', 'ep.person_id')
    .select(['ep.person_id', 'p.full_name', 'ep.apartment_count', 'ep.allocation_amount'])
    .where('ep.expense_id', '=', id)
    .orderBy('p.full_name')
    .execute();
  const rates = await db
    .selectFrom('expense_apartment_rates as r')
    .innerJoin('apartments as a', 'a.id', 'r.apartment_id')
    .select(['r.apartment_id', 'a.apartment_number', 'r.rate'])
    .where('r.expense_id', '=', id)
    .orderBy('a.sort_order')
    .execute();
  const allocations = await db
    .selectFrom('expense_allocations as al')
    .innerJoin('persons as p', 'p.id', 'al.person_id')
    .innerJoin('apartments as a', 'a.id', 'al.apartment_id')
    .select(['al.person_id', 'p.full_name', 'al.apartment_id', 'a.apartment_number', 'al.unit_rate', 'al.allocated_amount'])
    .where('al.expense_id', '=', id)
    .orderBy('a.sort_order')
    .orderBy('a.apartment_number')
    .execute();

  return {
    id: e.id,
    monthId: e.accounting_month_id,
    monthYear: e.m_year,
    monthNumber: e.m_month,
    monthStatus: e.m_status,
    templateId: e.template_id,
    name: e.name,
    description: e.description,
    supplierName: e.supplier_name,
    expenseType: e.expense_type,
    allocationMethod: e.allocation_method,
    totalAmount: e.total_amount,
    uniformRate: e.uniform_rate,
    expenseDate: e.expense_date,
    approvalStatus: e.approval_status,
    paymentStatus: e.payment_status,
    approvedAt: e.approved_at?.toISOString() ?? null,
    reversedAt: e.reversed_at?.toISOString() ?? null,
    reversalReason: e.reversal_reason,
    participants: participants.map((p) => ({
      personId: p.person_id,
      personName: p.full_name,
      apartmentCount: p.apartment_count,
      amount: p.allocation_amount,
    })),
    apartmentRates: rates.map((r) => ({ apartmentId: r.apartment_id, apartmentNumber: r.apartment_number, rate: r.rate })),
    allocations: allocations.map((a) => ({
      personId: a.person_id,
      personName: a.full_name,
      apartmentId: a.apartment_id,
      apartmentNumber: a.apartment_number,
      unitRate: a.unit_rate,
      amount: a.allocated_amount,
    })),
  };
}

export async function listExpenses(db: Database, buildingId: string, monthId: string): Promise<ExpenseSummaryDto[]> {
  await loadMonth(db, buildingId, monthId);
  const rows = await db
    .selectFrom('monthly_expenses as e')
    .leftJoin('expense_participants as ep', 'ep.expense_id', 'e.id')
    .select([
      'e.id',
      'e.name',
      'e.expense_type',
      'e.allocation_method',
      'e.total_amount',
      'e.approval_status',
      'e.payment_status',
      'e.created_at',
      (eb) => eb.fn.count<string>('ep.id').as('participant_count'),
      (eb) =>
        eb
          .selectFrom('expense_payments as xp')
          .select((x) => x.fn.coalesce(x.fn.sum<string>('xp.amount'), sql<string>`0`).as('s'))
          .whereRef('xp.expense_id', '=', 'e.id')
          .where('xp.status', '=', 'POSTED')
          .as('spent'),
    ])
    .where('e.accounting_month_id', '=', monthId)
    .groupBy('e.id')
    .orderBy('e.created_at')
    .execute();
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    expenseType: r.expense_type,
    allocationMethod: r.allocation_method,
    totalAmount: r.total_amount,
    approvalStatus: r.approval_status,
    paymentStatus: r.payment_status,
    participantCount: Number(r.participant_count),
    spentAmount: money.normalize(r.spent ?? '0'),
  }));
}

// ---------- Writing the definition ----------

type Definition = Omit<CreateExpenseRequest, 'monthId' | 'expenseDate'>;

async function writeDefinition(
  trx: Transaction<DB>,
  buildingId: string,
  expenseId: string,
  input: Definition,
): Promise<{ participantIds: string[]; rates: Map<string, string> }> {
  await loadPersons(trx, buildingId, input.participantPersonIds);
  const rateList = input.allocationMethod === 'CUSTOM_PER_APARTMENT' ? (input.apartmentRates ?? []) : [];
  await assertApartmentsExist(trx, buildingId, rateList.map((r) => r.apartmentId));

  await trx.deleteFrom('expense_participants').where('expense_id', '=', expenseId).execute();
  await trx.deleteFrom('expense_apartment_rates').where('expense_id', '=', expenseId).execute();
  await trx
    .insertInto('expense_participants')
    .values(input.participantPersonIds.map((person_id) => ({ expense_id: expenseId, person_id, apartment_count: null, allocation_amount: null })))
    .execute();
  const rates = new Map(rateList.map((r) => [r.apartmentId, money.normalize(r.rate)]));
  if (rates.size) {
    await trx
      .insertInto('expense_apartment_rates')
      .values([...rates].map(([apartment_id, rate]) => ({ expense_id: expenseId, apartment_id, rate })))
      .execute();
  }
  return { participantIds: input.participantPersonIds, rates };
}

function definitionColumns(input: Definition) {
  return {
    name: input.name,
    description: input.description ?? null,
    supplier_name: input.supplierName ?? null,
    allocation_method: input.allocationMethod,
    uniform_rate: input.allocationMethod === 'PER_APARTMENT_RATE' ? money.normalize(input.uniformRate!) : null,
  };
}

async function refreshDraftTotal(trx: Transaction<DB>, buildingId: string, expenseId: string, input: Definition, month: { year: number; month: number }, written: { participantIds: string[]; rates: Map<string, string> }) {
  const apartments = await apartmentsForMonth(trx, buildingId, written.participantIds, month);
  const total = draftTotalFor(
    {
      method: input.allocationMethod,
      totalAmount: input.totalAmount ?? null,
      uniformRate: input.uniformRate ?? null,
      rates: written.rates,
    },
    written.participantIds,
    apartments,
  );
  await trx.updateTable('monthly_expenses').set({ total_amount: total }).where('id', '=', expenseId).execute();
}

/** Writes the approval snapshot: per-apartment allocations and per-person totals. */
async function writeSnapshot(trx: Transaction<DB>, expenseId: string, result: AllocationResult) {
  await trx.deleteFrom('expense_allocations').where('expense_id', '=', expenseId).execute();
  await trx
    .insertInto('expense_allocations')
    .values(
      result.apartments.map((a) => ({
        expense_id: expenseId,
        person_id: a.personId,
        apartment_id: a.apartmentId,
        unit_rate: a.unitRate === null ? null : money.str(a.unitRate),
        allocated_amount: money.str(a.amount),
      })),
    )
    .execute();
  for (const p of result.persons) {
    await trx
      .updateTable('expense_participants')
      .set({ apartment_count: p.apartmentCount, allocation_amount: money.str(p.amount) })
      .where('expense_id', '=', expenseId)
      .where('person_id', '=', p.personId)
      .execute();
  }
}

/**
 * Re-computes an APPROVED expense's snapshot with the current participants and month assignments
 * (used when a late responsible person joins). The caller re-balances the affected residents.
 */
export async function recomputeApprovedExpense(trx: Transaction<DB>, buildingId: string, expenseId: string, month: { year: number; month: number }) {
  const e = await lockExpense(trx, buildingId, expenseId);
  if (e.approval_status !== 'APPROVED') return;
  await trx.deleteFrom('expense_allocations').where('expense_id', '=', expenseId).execute();
  const result = await computeAllocation(trx, buildingId, e, month);
  await trx.updateTable('monthly_expenses').set({ total_amount: money.str(result.total) }).where('id', '=', expenseId).execute();
  await writeSnapshot(trx, expenseId, result);
  await syncPaymentStatus(trx, expenseId);
}

// ---------- Commands ----------

export async function createExpense(db: Database, me: CurrentUser, input: CreateExpenseRequest): Promise<string> {
  return inTransaction(db, async (trx) => {
    const month = await loadMonth(trx, me.buildingId, input.monthId, 'share');
    assertMonthEditable(month);
    const expense = await trx
      .insertInto('monthly_expenses')
      .values({
        accounting_month_id: month.id,
        template_id: null,
        expense_type: 'VARIABLE',
        ...definitionColumns(input),
        total_amount: '0.00',
        expense_date: input.expenseDate,
        created_by: me.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const written = await writeDefinition(trx, me.buildingId, expense.id, input);
    await refreshDraftTotal(trx, me.buildingId, expense.id, input, month, written);
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'monthly_expense',
      entityId: expense.id,
      action: 'CREATE',
      newValues: { ...input },
    });
    return expense.id;
  });
}

/**
 * Replaces the definition. A DRAFT stays DRAFT. An APPROVED expense is re-calculated and
 * re-snapshotted in the same transaction (reason required; the previous snapshot is kept in the audit log).
 */
export async function updateExpense(
  db: Database,
  me: CurrentUser,
  id: string,
  input: UpdateExpenseRequest,
): Promise<ReallocationDto[]> {
  return inTransaction(db, async (trx) => {
    const before = await lockExpense(trx, me.buildingId, id);
    const month = await loadMonth(trx, me.buildingId, before.accounting_month_id, 'share');
    assertMonthEditable(month);
    if (before.approval_status !== 'DRAFT' && before.approval_status !== 'APPROVED') {
      throw Errors.unprocessable(ErrorCodes.EXPENSE_NOT_EDITABLE, `A ${before.approval_status} expense cannot be edited`);
    }
    const wasApproved = before.approval_status === 'APPROVED';
    if (wasApproved && !input.reason) {
      throw Errors.unprocessable(ErrorCodes.REASON_REQUIRED, 'Editing an approved expense requires a reason');
    }
    const oldSnapshot = wasApproved ? await getExpense(trx, me.buildingId, id) : null;
    const affectedPersons = new Set([...(oldSnapshot?.participants.map((p) => p.personId) ?? []), ...input.participantPersonIds]);

    // Remove the old snapshot first so the definition rows can be replaced.
    if (wasApproved) await trx.deleteFrom('expense_allocations').where('expense_id', '=', id).execute();
    await trx
      .updateTable('monthly_expenses')
      .set({ ...definitionColumns(input), expense_date: input.expenseDate })
      .where('id', '=', id)
      .execute();
    const written = await writeDefinition(trx, me.buildingId, id, input);
    await refreshDraftTotal(trx, me.buildingId, id, input, month, written);

    if (wasApproved) {
      const fresh = await lockExpense(trx, me.buildingId, id);
      const result = await computeAllocation(trx, me.buildingId, fresh, month);
      await trx.updateTable('monthly_expenses').set({ total_amount: money.str(result.total) }).where('id', '=', id).execute();
      await writeSnapshot(trx, id, result);
      // The total is a budget: lowering it below what was already spent simply shows as over-budget.
      await syncPaymentStatus(trx, id);
    }
    // Residents who paid more than their new due get the excess re-allocated (BRD v1.1 §5).
    const reallocations = wasApproved
      ? await rebalancePersons(trx, me, [...affectedPersons], `تعديل مصروف: ${input.name}`, input)
      : [];

    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'monthly_expense',
      entityId: id,
      action: 'UPDATE',
      oldValues: oldSnapshot ?? { name: before.name, totalAmount: before.total_amount, method: before.allocation_method },
      newValues: { ...input },
      reason: input.reason ?? null,
    });
    return reallocations;
  });
}

export async function previewExpense(db: Database, buildingId: string, id: string): Promise<ExpensePreviewDto> {
  const e = await db
    .selectFrom('monthly_expenses as e')
    .innerJoin('accounting_months as m', 'm.id', 'e.accounting_month_id')
    .selectAll('e')
    .select(['m.year as m_year', 'm.month as m_month'])
    .where('e.id', '=', id)
    .where('m.building_id', '=', buildingId)
    .executeTakeFirst();
  if (!e) throw Errors.notFound('Expense');
  try {
    const result = await computeAllocation(db, buildingId, e, { year: e.m_year, month: e.m_month });
    const names = await loadPersons(db, buildingId, result.persons.map((p) => p.personId));
    return {
      ok: true,
      total: money.str(result.total),
      persons: result.persons.map((p) => ({
        personId: p.personId,
        personName: names.get(p.personId) ?? '',
        apartmentCount: p.apartmentCount,
        amount: money.str(p.amount),
        apartments: result.apartments
          .filter((a) => a.personId === p.personId)
          .map((a) => ({ apartmentId: a.apartmentId, apartmentNumber: a.apartmentNumber, amount: money.str(a.amount) })),
      })),
    };
  } catch (err) {
    if (err instanceof AppError && err.code === ErrorCodes.ALLOCATION_INVALID) {
      return { ok: false, code: (err.details as { reason: string }).reason, message: err.message, details: (err.details as { details?: unknown }).details };
    }
    throw err;
  }
}

/** DRAFT → APPROVED: allocation is calculated with assignments on day 1 of the month and frozen as a snapshot. */
export async function approveExpense(db: Database, me: CurrentUser, id: string): Promise<void> {
  await inTransaction(db, async (trx) => {
    const e = await lockExpense(trx, me.buildingId, id);
    const month = await loadMonth(trx, me.buildingId, e.accounting_month_id, 'share');
    assertMonthEditable(month);
    if (e.approval_status !== 'DRAFT') {
      throw Errors.unprocessable(ErrorCodes.EXPENSE_NOT_DRAFT, 'Only a DRAFT expense can be approved');
    }
    const result = await computeAllocation(trx, me.buildingId, e, month);
    await trx
      .updateTable('monthly_expenses')
      .set({ approval_status: 'APPROVED', total_amount: money.str(result.total), approved_at: new Date(), approved_by: me.id })
      .where('id', '=', id)
      .execute();
    await writeSnapshot(trx, id, result);
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'monthly_expense',
      entityId: id,
      action: 'APPROVE',
      newValues: {
        total: money.str(result.total),
        persons: result.persons.map((p) => ({ personId: p.personId, apartments: p.apartmentCount, amount: money.str(p.amount) })),
      },
    });
  });
}

/** Approves every DRAFT of the month, each in its own transaction; failures are reported, not fatal. */
export async function approveAllDrafts(db: Database, me: CurrentUser, monthId: string): Promise<BulkApproveResultDto> {
  const month = await loadMonth(db, me.buildingId, monthId);
  assertMonthEditable(month);
  const drafts = await db
    .selectFrom('monthly_expenses')
    .select(['id', 'name'])
    .where('accounting_month_id', '=', monthId)
    .where('approval_status', '=', 'DRAFT')
    .orderBy('created_at')
    .execute();
  const result: BulkApproveResultDto = { approved: [], failed: [] };
  for (const d of drafts) {
    try {
      await approveExpense(db, me, d.id);
      result.approved.push(d.id);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      result.failed.push({ expenseId: d.id, name: d.name, code: err.code, message: err.message });
    }
  }
  return result;
}

async function endExpense(
  db: Database,
  me: CurrentUser,
  id: string,
  reason: string,
  from: 'DRAFT' | 'APPROVED',
  to: 'CANCELLED' | 'REVERSED',
  overdraft: OverdraftInput = {},
): Promise<ReallocationDto[]> {
  return inTransaction(db, async (trx) => {
    const e = await lockExpense(trx, me.buildingId, id);
    const month = await loadMonth(trx, me.buildingId, e.accounting_month_id, 'share');
    assertMonthEditable(month);
    if (e.approval_status !== from) {
      throw Errors.unprocessable(
        from === 'DRAFT' ? ErrorCodes.EXPENSE_NOT_DRAFT : ErrorCodes.EXPENSE_NOT_APPROVED,
        `Only a ${from} expense can be ${to.toLowerCase()}`,
      );
    }
    if (to === 'REVERSED' && (await postedPaidAmount(trx, id)) > 0) {
      throw Errors.unprocessable(ErrorCodes.EXPENSE_HAS_PAYMENTS, 'Reverse the supplier payments of this expense first');
    }
    await trx
      .updateTable('monthly_expenses')
      .set({ approval_status: to, reversed_at: new Date(), reversed_by: me.id, reversal_reason: reason })
      .where('id', '=', id)
      .execute();
    const persons =
      to === 'REVERSED'
        ? (await trx.selectFrom('expense_allocations').select('person_id').where('expense_id', '=', id).execute()).map((r) => r.person_id)
        : [];
    const reallocations = await rebalancePersons(trx, me, persons, `عكس مصروف: ${e.name}`, overdraft);
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'monthly_expense',
      entityId: id,
      action: 'REVERSE',
      oldValues: { approvalStatus: from },
      newValues: { approvalStatus: to },
      reason,
    });
    return reallocations;
  });
}

/** DRAFT → CANCELLED. The record stays (and a recurring template is not generated again for that month). */
export const cancelExpense = (db: Database, me: CurrentUser, id: string, reason: string) =>
  endExpense(db, me, id, reason, 'DRAFT', 'CANCELLED');

/**
 * APPROVED → REVERSED (ADMIN). The snapshot is kept for history; reversed expenses no longer count in dues.
 * Blocked while supplier payments exist; resident payments for it are re-allocated.
 */
export const reverseExpense = (db: Database, me: CurrentUser, id: string, reason: string, overdraft: OverdraftInput = {}) =>
  endExpense(db, me, id, reason, 'APPROVED', 'REVERSED', overdraft);

/** Copies this month's definition back to its template, so future months use it (BRD v1.1 §4.1 rule 4). */
export async function applyToTemplate(db: Database, me: CurrentUser, id: string): Promise<string> {
  return inTransaction(db, async (trx) => {
    const e = await lockExpense(trx, me.buildingId, id);
    if (!e.template_id) {
      throw Errors.unprocessable(ErrorCodes.TEMPLATE_NOT_LINKED, 'This expense was not generated from a template');
    }
    const { def, participantIds } = await loadDefinition(trx, e);
    const before = await trx.selectFrom('expense_templates').selectAll().where('id', '=', e.template_id).forUpdate().executeTakeFirstOrThrow();
    await trx
      .updateTable('expense_templates')
      .set({
        name: e.name,
        description: e.description,
        supplier_name: e.supplier_name,
        allocation_method: e.allocation_method,
        default_amount: e.allocation_method === 'EQUAL_PER_APARTMENT' ? e.total_amount : null,
        uniform_rate: e.uniform_rate,
      })
      .where('id', '=', e.template_id)
      .execute();
    await trx.deleteFrom('expense_template_participants').where('template_id', '=', e.template_id).execute();
    await trx.deleteFrom('expense_template_apartment_rates').where('template_id', '=', e.template_id).execute();
    if (participantIds.length) {
      await trx
        .insertInto('expense_template_participants')
        .values(participantIds.map((person_id) => ({ template_id: e.template_id!, person_id })))
        .execute();
    }
    if (def.rates.size) {
      await trx
        .insertInto('expense_template_apartment_rates')
        .values([...def.rates].map(([apartment_id, rate]) => ({ template_id: e.template_id!, apartment_id, rate })))
        .execute();
    }
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'expense_template',
      entityId: e.template_id,
      action: 'UPDATE',
      oldValues: { name: before.name, method: before.allocation_method, defaultAmount: before.default_amount, uniformRate: before.uniform_rate },
      newValues: { fromExpense: id, name: e.name, method: e.allocation_method, total: e.total_amount, uniformRate: e.uniform_rate },
    });
    return e.template_id;
  });
}
