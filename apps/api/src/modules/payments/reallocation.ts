import type { Transaction } from 'kysely';
import { ACCOUNT_FOR, Money, planReallocation, type PersonMonthState } from '@bfm/domain';
import type { ReallocationDto } from '@bfm/contracts';
import type { DB } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { postEntries, today, type LedgerEntry, type OverdraftInput } from '../treasury/ledger';
import { receivedYearMonth } from './service';

const str = (m: Money) => Money.toDecimalString(m);

/**
 * BRD v1.1 §5: when a month's paid amount becomes larger than its due (an approved expense was
 * reduced or reversed, an adjustment lowered the due), the excess is re-allocated to the person's
 * oldest outstanding months; whatever remains becomes an extra contribution (Reserve).
 * Money moving between OPERATING and RESERVE is recorded as a REALLOCATION transfer pair.
 * Must run inside the transaction that changed the due (the DB rejects paid > due at commit).
 */
export async function rebalancePersons(
  trx: Transaction<DB>,
  me: CurrentUser,
  personIds: string[],
  reason: string,
  overdraft: OverdraftInput = {},
): Promise<ReallocationDto[]> {
  const results: ReallocationDto[] = [];
  for (const personId of [...new Set(personIds)].sort()) {
    const r = await rebalancePerson(trx, me, personId, reason, overdraft);
    if (r) results.push(r);
  }
  return results;
}

async function rebalancePerson(
  trx: Transaction<DB>,
  me: CurrentUser,
  personId: string,
  reason: string,
  overdraft: OverdraftInput,
): Promise<ReallocationDto | null> {
  const person = await trx.selectFrom('persons').select(['id', 'full_name']).where('id', '=', personId).forUpdate().executeTakeFirstOrThrow();

  const dues = await trx
    .selectFrom('v_person_monthly_dues as v')
    .innerJoin('accounting_months as m', 'm.id', 'v.accounting_month_id')
    .select(['v.accounting_month_id', 'm.year', 'm.month', 'm.period_type', 'v.total_due', 'v.paid_amount'])
    .where('v.person_id', '=', personId)
    .execute();
  if (!dues.some((d) => Money.parse(d.paid_amount) > Money.parse(d.total_due))) return null;

  const allocations = await trx
    .selectFrom('payment_allocations as pa')
    .innerJoin('payments as p', 'p.id', 'pa.payment_id')
    .select(['pa.id', 'pa.payment_id', 'pa.accounting_month_id', 'pa.amount', 'p.received_at', 'p.created_at', 'p.receipt_number', 'p.kind'])
    .where('p.person_id', '=', personId)
    .where('p.status', '=', 'POSTED')
    .where('pa.status', '=', 'ACTIVE')
    .execute();

  const states: PersonMonthState[] = dues.map((d) => ({
    monthId: d.accounting_month_id,
    year: d.year,
    month: d.month,
    isOpening: d.period_type === 'OPENING',
    due: Money.parse(d.total_due),
    allocations: allocations
      .filter((a) => a.accounting_month_id === d.accounting_month_id)
      .map((a) => ({
        allocationId: a.id,
        paymentId: a.payment_id,
        received: receivedYearMonth(a.received_at),
        paymentSeq: a.created_at.getTime(),
        amount: Money.parse(a.amount),
      })),
  }));
  const plan = planReallocation(states);
  if (plan.reduce.length === 0) return null;

  const voidReason = `إعادة توزيع: ${reason}`;
  const now = new Date();

  // 1) Reduce over-paid allocations (void + re-create the part that stays).
  for (const r of plan.reduce) {
    await trx.updateTable('payment_allocations').set({ status: 'VOIDED', voided_at: now, voided_reason: voidReason }).where('id', '=', r.allocationId).execute();
    if (r.keep > 0) {
      await trx.insertInto('payment_allocations').values({ payment_id: r.paymentId, accounting_month_id: r.monthId, amount: str(r.keep), origin: 'REALLOCATION' }).execute();
    }
  }

  // 2) Place moved amounts (merging with an existing active allocation of the same payment and month).
  const placed = new Map<string, Money>(); // `${paymentId}|${monthId}`
  const extra = new Map<string, Money>(); // paymentId
  for (const mv of plan.moves) {
    if (mv.toMonthId) {
      const k = `${mv.paymentId}|${mv.toMonthId}`;
      placed.set(k, Money.add(placed.get(k) ?? Money.zero, mv.amount));
    } else {
      extra.set(mv.paymentId, Money.add(extra.get(mv.paymentId) ?? Money.zero, mv.amount));
    }
  }
  for (const [k, amount] of placed) {
    const [paymentId, monthId] = k.split('|') as [string, string];
    const existing = await trx
      .selectFrom('payment_allocations')
      .select(['id', 'amount'])
      .where('payment_id', '=', paymentId)
      .where('accounting_month_id', '=', monthId)
      .where('status', '=', 'ACTIVE')
      .executeTakeFirst();
    let total = amount;
    if (existing) {
      total = Money.add(total, Money.parse(existing.amount));
      await trx.updateTable('payment_allocations').set({ status: 'VOIDED', voided_at: now, voided_reason: voidReason }).where('id', '=', existing.id).execute();
    }
    await trx.insertInto('payment_allocations').values({ payment_id: paymentId, accounting_month_id: monthId, amount: str(total), origin: 'REALLOCATION' }).execute();
  }
  // Cash collections: the unplaced part becomes an extra contribution (Reserve).
  // Non-cash payments (resident paid an expense / used their credit): it goes back to the resident's credit.
  const kindOf = new Map(allocations.map((a) => [a.payment_id, a.kind]));
  for (const [paymentId, amount] of extra) {
    const p = await trx.selectFrom('payments').select(['extra_contribution_amount', 'credit_amount', 'receipt_number']).where('id', '=', paymentId).executeTakeFirstOrThrow();
    if (kindOf.get(paymentId) === 'COLLECTION') {
      await trx
        .updateTable('payments')
        .set({ extra_contribution_amount: str(Money.add(Money.parse(p.extra_contribution_amount), amount)) })
        .where('id', '=', paymentId)
        .execute();
    } else {
      await trx
        .updateTable('payments')
        .set({ credit_amount: str(Money.add(Money.parse(p.credit_amount), amount)) })
        .where('id', '=', paymentId)
        .execute();
      await trx
        .insertInto('resident_credit_entries')
        .values({
          building_id: me.buildingId,
          person_id: personId,
          direction: 'IN',
          kind: 'REALLOCATION',
          amount: str(amount),
          source_id: paymentId,
          description: `${voidReason} (${p.receipt_number})`,
          created_by: me.id,
        })
        .execute();
    }
  }

  // 3) Ledger: transfer the cash whose account classification changed (cash collections only —
  //    non-cash payments never moved money through the treasury).
  const flows = new Map<string, Money>(); // `${paymentId}|${from}|${to}`
  for (const mv of plan.moves) {
    if (kindOf.get(mv.paymentId) !== 'COLLECTION') continue;
    const from = ACCOUNT_FOR[mv.fromClass];
    const to = ACCOUNT_FOR[mv.toClass];
    if (from === to) continue;
    const k = `${mv.paymentId}|${from}|${to}`;
    flows.set(k, Money.add(flows.get(k) ?? Money.zero, mv.amount));
  }
  const entries: LedgerEntry[] = [];
  const date = today();
  for (const [k, amount] of flows) {
    const [paymentId, from, to] = k.split('|') as [string, 'OPERATING' | 'RESERVE', 'OPERATING' | 'RESERVE'];
    const group = crypto.randomUUID();
    const base = { type: 'REALLOCATION', amount, sourceType: 'REALLOCATION' as const, sourceId: paymentId, description: voidReason, date, transferGroupId: group };
    entries.push({ ...base, account: from, direction: 'OUT' }, { ...base, account: to, direction: 'IN' });
  }
  await postEntries(trx, me, entries, overdraft);

  const receipts = new Map(allocations.map((a) => [a.payment_id, a.receipt_number]));
  const monthOf = new Map(dues.map((d) => [d.accounting_month_id, { year: d.year, month: d.month, isOpening: d.period_type === 'OPENING' }]));
  const dto: ReallocationDto = {
    personId,
    personName: person.full_name,
    moves: plan.moves.map((mv) => ({
      paymentId: mv.paymentId,
      receiptNumber: receipts.get(mv.paymentId) ?? '',
      from: monthOf.get(mv.fromMonthId)!,
      to: mv.toMonthId ? monthOf.get(mv.toMonthId)! : null,
      amount: str(mv.amount),
    })),
  };
  await writeAudit(trx, {
    buildingId: me.buildingId,
    userId: me.id,
    entityType: 'person',
    entityId: personId,
    action: 'UPDATE',
    newValues: { reallocation: dto.moves },
    reason: voidReason,
  });
  return dto;
}
