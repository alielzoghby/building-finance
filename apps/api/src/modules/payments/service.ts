import { sql, type Transaction } from 'kysely';
import {
  ACCOUNT_FOR,
  Money,
  PaymentAllocationError,
  TRANSACTION_TYPE_FOR,
  dateInTimeZone,
  planAutoAllocation,
  planManualAllocation,
  type OutstandingMonth,
  type PaymentPlan,
} from '@bfm/domain';
import {
  ErrorCodes,
  type CreatePaymentRequest,
  type OutstandingMonthDto,
  type PaymentDto,
  type PaymentPreviewDto,
  type PaymentPreviewRequest,
  type ReverseWithOverdraftRequest,
} from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { DB } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { AppError, Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';
import { loadPersons } from '../expenses/shared';
import { BUILDING_TZ, assertNotFuture, instantFor, postEntries, reverseEntriesOf, type LedgerEntry } from '../treasury/ledger';
import { reverseExpensePaymentIn } from './expense-payments.service';

const str = (m: Money) => Money.toDecimalString(m);

export async function outstandingMonths(db: Database | Transaction<DB>, personId: string): Promise<OutstandingMonthDto[]> {
  const rows = await db
    .selectFrom('v_person_monthly_dues as v')
    .innerJoin('accounting_months as m', 'm.id', 'v.accounting_month_id')
    .select(['v.accounting_month_id', 'm.year', 'm.month', 'm.period_type', 'v.total_due', 'v.paid_amount', 'v.remaining_amount'])
    .where('v.person_id', '=', personId)
    .where('v.remaining_amount', '>', '0')
    .orderBy('m.period_type') // OPENING before REGULAR
    .orderBy('m.year')
    .orderBy('m.month')
    .execute();
  return rows.map((r) => ({
    monthId: r.accounting_month_id,
    year: r.year,
    month: r.month,
    isOpening: r.period_type === 'OPENING',
    totalDue: r.total_due,
    paidAmount: r.paid_amount,
    remaining: r.remaining_amount,
  }));
}

export function toOutstanding(rows: OutstandingMonthDto[]): OutstandingMonth[] {
  return rows.map((r) => ({ monthId: r.monthId, year: r.year, month: r.month, isOpening: r.isOpening, remaining: Money.parse(r.remaining) }));
}

function plan(input: PaymentPreviewRequest, outstanding: OutstandingMonth[]): PaymentPlan {
  const received = { year: Number(input.receivedDate.slice(0, 4)), month: Number(input.receivedDate.slice(5, 7)) };
  try {
    return input.mode === 'AUTO'
      ? planAutoAllocation(Money.parse(input.amount), outstanding, received)
      : planManualAllocation(
          Money.parse(input.amount),
          outstanding,
          (input.allocations ?? []).map((a) => ({ monthId: a.monthId, amount: Money.parse(a.amount) })),
          received,
        );
  } catch (err) {
    if (err instanceof PaymentAllocationError) {
      throw Errors.unprocessable(ErrorCodes.PAYMENT_ALLOCATION_INVALID, err.message, { reason: err.code, details: err.details });
    }
    throw err;
  }
}

function toPreview(p: PaymentPlan, outstanding: OutstandingMonthDto[]): PaymentPreviewDto {
  const byId = new Map(outstanding.map((o) => [o.monthId, o]));
  const before = Money.sum(outstanding.map((o) => Money.parse(o.remaining)));
  const allocated = Money.sum(p.allocations.map((a) => a.amount));
  const sumFor = (acc: 'OPERATING' | 'RESERVE') => str(Money.sum(p.ledger.filter((l) => ACCOUNT_FOR[l.cls] === acc).map((l) => l.amount)));
  return {
    allocations: p.allocations.map((a) => {
      const o = byId.get(a.monthId)!;
      return { monthId: a.monthId, year: o.year, month: o.month, isOpening: o.isOpening, amount: str(a.amount), classification: a.classification };
    }),
    extra: str(p.extra),
    toOperating: sumFor('OPERATING'),
    toReserve: sumFor('RESERVE'),
    extraWhileOutstanding: p.extraWhileOutstanding,
    outstandingBefore: str(before),
    outstandingAfter: str(Money.subtract(before, allocated)),
  };
}

export async function previewPayment(db: Database, buildingId: string, input: PaymentPreviewRequest): Promise<PaymentPreviewDto> {
  await loadPersons(db, buildingId, [input.personId]);
  assertNotFuture(input.receivedDate);
  const outstanding = await outstandingMonths(db, input.personId);
  return toPreview(plan(input, toOutstanding(outstanding)), outstanding);
}

export async function nextReceiptNumber(trx: Transaction<DB>, buildingId: string, year: number): Promise<string> {
  // Row-locked upsert: gapless per building and year.
  const r = await sql<{ last_number: number }>`
    INSERT INTO receipt_counters (building_id, year, last_number) VALUES (${buildingId}, ${year}, 1)
    ON CONFLICT (building_id, year) DO UPDATE SET last_number = receipt_counters.last_number + 1
    RETURNING last_number`.execute(trx);
  return `RCP-${year}-${String(r.rows[0]!.last_number).padStart(6, '0')}`;
}

/** Records a collection in one transaction: payment, allocations, ledger entries, receipt, audit. */
export async function createPayment(db: Database, me: CurrentUser, input: CreatePaymentRequest): Promise<string> {
  assertNotFuture(input.receivedDate);
  return inTransaction(db, async (trx) => {
    await loadPersons(trx, me.buildingId, [input.personId]);
    // Serialise collections for the same person (remaining dues are read below).
    await trx.selectFrom('persons').select('id').where('id', '=', input.personId).forUpdate().execute();

    const outstanding = await outstandingMonths(trx, input.personId);
    const p = plan(input, toOutstanding(outstanding));
    if (p.extraWhileOutstanding && !input.confirmExtraWhileOutstanding) {
      throw new AppError(ErrorCodes.EXTRA_NOT_CONFIRMED, 422, 'Part of the payment is left as extra contribution while dues remain; confirm explicitly', {
        preview: toPreview(p, outstanding),
      });
    }

    const year = Number(input.receivedDate.slice(0, 4));
    const receipt = await nextReceiptNumber(trx, me.buildingId, year);
    const payment = await trx
      .insertInto('payments')
      .values({
        building_id: me.buildingId,
        receipt_number: receipt,
        person_id: input.personId,
        total_amount: str(Money.parse(input.amount)),
        extra_contribution_amount: str(p.extra),
        allocation_mode: input.mode,
        payment_method: input.method,
        received_at: instantFor(input.receivedDate),
        notes: input.notes ?? null,
        created_by: me.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    if (p.allocations.length) {
      await trx
        .insertInto('payment_allocations')
        .values(p.allocations.map((a) => ({ payment_id: payment.id, accounting_month_id: a.monthId, amount: str(a.amount) })))
        .execute();
    }

    // One IN entry per (classification, due month), plus the extra contribution.
    // Late dues go to the Reserve as "إيداع متأخرات شهر X" (approved 2026-11-04).
    const person = await trx.selectFrom('persons').select('full_name').where('id', '=', input.personId).executeTakeFirstOrThrow();
    const monthOf = new Map(outstanding.map((o) => [o.monthId, o]));
    const describe = (a: { monthId: string; classification: string }) => {
      if (a.classification !== 'ARREARS') return `تحصيل ${receipt}`;
      const m = monthOf.get(a.monthId);
      const which = !m ? '' : m.isOpening ? ' (رصيد افتتاحي)' : ` شهر ${m.month}/${m.year}`;
      return `إيداع متأخرات${which} — ${person.full_name} — ${receipt}`;
    };
    const entries: LedgerEntry[] = p.allocations.map((a) => ({
      account: ACCOUNT_FOR[a.classification],
      type: TRANSACTION_TYPE_FOR[a.classification],
      direction: 'IN' as const,
      amount: a.amount,
      sourceType: 'PAYMENT' as const,
      sourceId: payment.id,
      description: describe(a),
      date: input.receivedDate,
      dueMonthId: a.monthId,
    }));
    if (p.extra > 0) {
      entries.push({
        account: 'RESERVE',
        type: 'EXTRA_CONTRIBUTION',
        direction: 'IN',
        amount: p.extra,
        sourceType: 'PAYMENT',
        sourceId: payment.id,
        description: `مساهمة إضافية ${receipt}`,
        date: input.receivedDate,
        dueMonthId: null,
      });
    }
    await postEntries(trx, me, entries);

    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'payment',
      entityId: payment.id,
      action: 'CREATE',
      newValues: { receipt, ...input, extra: str(p.extra) },
    });
    return payment.id;
  });
}

export async function getPayment(db: Database, buildingId: string, id: string): Promise<PaymentDto> {
  const p = await db
    .selectFrom('payments as p')
    .innerJoin('persons as pr', 'pr.id', 'p.person_id')
    .leftJoin('app_users as u', 'u.id', 'p.created_by')
    .selectAll('p')
    .select(['pr.full_name', 'u.full_name as created_by_name'])
    .where('p.id', '=', id)
    .where('p.building_id', '=', buildingId)
    .executeTakeFirst();
  if (!p) throw Errors.notFound('Payment');
  const allocations = await db
    .selectFrom('payment_allocations as pa')
    .innerJoin('accounting_months as m', 'm.id', 'pa.accounting_month_id')
    .select(['pa.accounting_month_id', 'm.year', 'm.month', 'm.period_type', 'pa.amount', 'pa.status', 'pa.origin'])
    .where('pa.payment_id', '=', id)
    .orderBy('pa.created_at')
    .execute();
  const ledger = await db
    .selectFrom('treasury_transactions as t')
    .innerJoin('financial_accounts as a', 'a.id', 't.account_id')
    .select(['a.account_type', 't.transaction_type', 't.direction', 't.amount'])
    .where('t.source_id', '=', id)
    .orderBy('t.created_at')
    .execute();
  return {
    id: p.id,
    receiptNumber: p.receipt_number,
    personId: p.person_id,
    personName: p.full_name,
    kind: p.kind,
    totalAmount: p.total_amount,
    creditAmount: p.credit_amount,
    extraContribution: p.extra_contribution_amount,
    mode: p.allocation_mode,
    method: p.payment_method,
    receivedAt: p.received_at.toISOString(),
    notes: p.notes,
    status: p.status,
    reversalReason: p.reversal_reason,
    createdByName: p.created_by_name,
    allocations: allocations.map((a) => ({
      monthId: a.accounting_month_id,
      year: a.year,
      month: a.month,
      isOpening: a.period_type === 'OPENING',
      amount: a.amount,
      status: a.status,
      origin: a.origin,
    })),
    ledger: ledger.map((l) => ({ account: l.account_type, type: l.transaction_type, direction: l.direction, amount: l.amount })),
  };
}

/** ADMIN: POSTED → REVERSED. Allocations are voided and every ledger entry of the payment is mirrored. */
export async function reversePayment(db: Database, me: CurrentUser, id: string, input: ReverseWithOverdraftRequest) {
  await inTransaction(db, async (trx) => {
    const p = await trx.selectFrom('payments').selectAll().where('id', '=', id).where('building_id', '=', me.buildingId).forUpdate().executeTakeFirst();
    if (!p) throw Errors.notFound('Payment');
    if (p.status !== 'POSTED') throw Errors.unprocessable(ErrorCodes.PAYMENT_NOT_POSTED, 'Payment is already reversed');
    await trx.selectFrom('persons').select('id').where('id', '=', p.person_id).forUpdate().execute();

    await trx
      .updateTable('payment_allocations')
      .set({ status: 'VOIDED', voided_at: new Date(), voided_reason: `عكس الإيصال: ${input.reason}` })
      .where('payment_id', '=', id)
      .where('status', '=', 'ACTIVE')
      .execute();

    if (p.kind === 'ON_BEHALF') {
      // The expense the resident paid becomes unpaid again (its OUT entries are mirrored first,
      // so the dues reversal below never makes an account negative), and their credit is removed.
      const ep = await trx.selectFrom('expense_payments').select('id').where('resident_payment_id', '=', id).executeTakeFirst();
      if (ep) await reverseExpensePaymentIn(trx, me, ep.id, input, true);
      const credit = Money.parse(p.credit_amount);
      if (credit > 0) {
        await trx
          .insertInto('resident_credit_entries')
          .values({
            building_id: me.buildingId,
            person_id: p.person_id,
            direction: 'OUT',
            kind: 'REVERSAL',
            amount: str(credit),
            source_id: id,
            description: `عكس ${p.receipt_number}`,
            created_by: me.id,
          })
          .execute();
      }
    } else if (p.kind === 'CREDIT_APPLICATION') {
      // The credit that was used comes back (the part already returned by re-allocation is excluded).
      const back = Money.subtract(Money.parse(p.total_amount), Money.parse(p.credit_amount));
      if (back > 0) {
        await trx
          .insertInto('resident_credit_entries')
          .values({
            building_id: me.buildingId,
            person_id: p.person_id,
            direction: 'IN',
            kind: 'REVERSAL',
            amount: str(back),
            source_id: id,
            description: `عكس ${p.receipt_number}`,
            created_by: me.id,
          })
          .execute();
      }
    }
    await reverseEntriesOf(trx, me, id, ['PAYMENT', 'REALLOCATION'], `عكس ${p.receipt_number}: ${input.reason}`, input);
    await trx
      .updateTable('payments')
      .set({ status: 'REVERSED', reversed_at: new Date(), reversed_by: me.id, reversal_reason: input.reason })
      .where('id', '=', id)
      .execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'payment',
      entityId: id,
      action: 'REVERSE',
      oldValues: { status: 'POSTED' },
      newValues: { status: 'REVERSED' },
      reason: input.reason,
    });
  });
}

export function receivedYearMonth(receivedAt: Date) {
  const d = dateInTimeZone(receivedAt, BUILDING_TZ);
  return { year: Number(d.slice(0, 4)), month: Number(d.slice(5, 7)) };
}
