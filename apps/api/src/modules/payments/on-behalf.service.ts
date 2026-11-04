import type { Transaction } from 'kysely';
import { ACCOUNT_FOR, Money, TRANSACTION_TYPE_FOR, planAutoAllocation, type AccountType } from '@bfm/domain';
import {
  ErrorCodes,
  type ApplyCreditRequest,
  type OnBehalfPaymentRequest,
  type OnBehalfResultDto,
  type RefundCreditRequest,
  type ResidentCreditDto,
} from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { DB } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';
import { loadPersons } from '../expenses/shared';
import { assertNotFuture, instantFor, postEntries, today, type LedgerEntry } from '../treasury/ledger';
import { assertBudget, syncPaymentStatus } from './expense-payments.service';
import { nextReceiptNumber, outstandingMonths, toOutstanding } from './service';

const str = (m: Money) => Money.toDecimalString(m);

/**
 * A resident paid (part of) an expense out of pocket (approved 2026-11-03):
 *  - the amount settles their oldest dues (receipt issued; ledger IN by classification),
 *  - the expense is paid by the same amount (ledger OUT from the same accounts → the treasury is unchanged),
 *  - any excess over their dues becomes RESIDENT CREDIT (owed to them; refunded or applied later).
 */
export async function payOnBehalf(
  db: Database,
  me: CurrentUser,
  expenseId: string,
  input: OnBehalfPaymentRequest,
): Promise<OnBehalfResultDto> {
  assertNotFuture(input.paidDate);
  return inTransaction(db, async (trx) => {
    const e = await trx
      .selectFrom('monthly_expenses as e')
      .innerJoin('accounting_months as m', 'm.id', 'e.accounting_month_id')
      .select(['e.id', 'e.name', 'e.total_amount', 'e.approval_status'])
      .where('e.id', '=', expenseId)
      .where('m.building_id', '=', me.buildingId)
      .forUpdate('e')
      .executeTakeFirst();
    if (!e) throw Errors.notFound('Expense');
    if (e.approval_status !== 'APPROVED') throw Errors.unprocessable(ErrorCodes.EXPENSE_NOT_APPROVED, 'Only an approved expense can be paid');
    const amount = Money.parse(input.amount);
    await assertBudget(trx, expenseId, e.total_amount, amount, input.confirmOverBudget);

    await loadPersons(trx, me.buildingId, [input.personId]);
    await trx.selectFrom('persons').select('id').where('id', '=', input.personId).forUpdate().execute();
    const outstanding = await outstandingMonths(trx, input.personId);
    const received = { year: Number(input.paidDate.slice(0, 4)), month: Number(input.paidDate.slice(5, 7)) };
    const plan = planAutoAllocation(amount, toOutstanding(outstanding), received);
    const credit = plan.extra; // not an extra contribution: owed to the resident

    const receipt = await nextReceiptNumber(trx, me.buildingId, received.year);
    const payment = await trx
      .insertInto('payments')
      .values({
        building_id: me.buildingId,
        receipt_number: receipt,
        person_id: input.personId,
        total_amount: str(amount),
        credit_amount: str(credit),
        allocation_mode: 'AUTO',
        payment_method: 'OTHER',
        received_at: instantFor(input.paidDate),
        notes: `دفع مصروف "${e.name}" من جيبه${input.notes ? ` — ${input.notes}` : ''}`,
        kind: 'ON_BEHALF',
        created_by: me.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (plan.allocations.length) {
      await trx
        .insertInto('payment_allocations')
        .values(plan.allocations.map((a) => ({ payment_id: payment.id, accounting_month_id: a.monthId, amount: str(a.amount) })))
        .execute();
    }

    const expensePayment = await trx
      .insertInto('expense_payments')
      .values({
        expense_id: expenseId,
        amount: str(amount),
        paid_at: instantFor(input.paidDate),
        payment_method: 'OTHER',
        notes: input.notes ?? null,
        funding: 'RESIDENT',
        paid_by_person_id: input.personId,
        resident_payment_id: payment.id,
        resident_credit_amount: str(credit),
        created_by: me.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    // Dues part: IN by classification, mirrored by OUT for the expense from the same account (net zero).
    const entries: LedgerEntry[] = [];
    const outByAccount = new Map<AccountType, Money>();
    for (const a of plan.allocations) {
      const account = ACCOUNT_FOR[a.classification];
      entries.push({
        account,
        type: TRANSACTION_TYPE_FOR[a.classification],
        direction: 'IN',
        amount: a.amount,
        sourceType: 'PAYMENT',
        sourceId: payment.id,
        description: `سداد ${receipt} (دفع مصروف ${e.name})`,
        date: input.paidDate,
        dueMonthId: a.monthId,
      });
      outByAccount.set(account, Money.add(outByAccount.get(account) ?? Money.zero, a.amount));
    }
    for (const [account, value] of outByAccount) {
      entries.push({
        account,
        type: 'EXPENSE_PAYMENT',
        direction: 'OUT',
        amount: value,
        sourceType: 'EXPENSE_PAYMENT',
        sourceId: expensePayment.id,
        description: `مصروف ${e.name} دفعه ساكن (${receipt})`,
        date: input.paidDate,
      });
    }
    await postEntries(trx, me, entries);

    if (credit > 0) {
      await trx
        .insertInto('resident_credit_entries')
        .values({
          building_id: me.buildingId,
          person_id: input.personId,
          direction: 'IN',
          kind: 'ON_BEHALF_EXCESS',
          amount: str(credit),
          source_id: payment.id,
          description: `زيادة عن مستحقاته في دفع مصروف ${e.name} (${receipt})`,
          created_by: me.id,
        })
        .execute();
    }
    await syncPaymentStatus(trx, expenseId);
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'payment',
      entityId: payment.id,
      action: 'CREATE',
      newValues: { onBehalfOfExpense: expenseId, receipt, ...input, credit: str(credit) },
    });

    const byId = new Map(outstanding.map((o) => [o.monthId, o]));
    return {
      paymentId: payment.id,
      receiptNumber: receipt,
      allocations: plan.allocations.map((a) => {
        const o = byId.get(a.monthId)!;
        return { monthId: a.monthId, year: o.year, month: o.month, isOpening: o.isOpening, amount: str(a.amount) };
      }),
      creditAmount: str(credit),
    };
  });
}

// ---------- Resident credit ----------

async function creditBalance(trx: Transaction<DB> | Database, personId: string): Promise<Money> {
  const r = await trx.selectFrom('v_resident_credit_balances').select('balance').where('person_id', '=', personId).executeTakeFirst();
  return Money.parse(r?.balance ?? '0');
}

export async function getResidentCredit(db: Database, buildingId: string, personId: string): Promise<ResidentCreditDto> {
  await loadPersons(db, buildingId, [personId]);
  const entries = await db
    .selectFrom('resident_credit_entries')
    .selectAll()
    .where('person_id', '=', personId)
    .orderBy('created_at', 'desc')
    .execute();
  return {
    personId,
    balance: str(await creditBalance(db, personId)),
    entries: entries.map((x) => ({
      id: x.id,
      direction: x.direction,
      kind: x.kind,
      amount: x.amount,
      description: x.description,
      createdAt: x.created_at.toISOString(),
    })),
  };
}

/** Uses the resident's credit to pay their outstanding dues, oldest first (no treasury movement). */
export async function applyCredit(db: Database, me: CurrentUser, personId: string, input: ApplyCreditRequest): Promise<string> {
  return inTransaction(db, async (trx) => {
    await loadPersons(trx, me.buildingId, [personId]);
    await trx.selectFrom('persons').select('id').where('id', '=', personId).forUpdate().execute();
    const balance = await creditBalance(trx, personId);
    const outstanding = await outstandingMonths(trx, personId);
    const owed = Money.sum(outstanding.map((o) => Money.parse(o.remaining)));
    const requested = input.amount ? Money.parse(input.amount) : balance;
    if (requested > balance) {
      throw Errors.unprocessable(ErrorCodes.CREDIT_INSUFFICIENT, 'The amount is more than the resident credit', { balance: str(balance) });
    }
    const amount = Money.min(requested, owed);
    if (amount <= 0) throw Errors.unprocessable(ErrorCodes.NOTHING_TO_APPLY, 'Nothing to apply: no credit or no outstanding dues');

    const date = today(); // building timezone
    const plan = planAutoAllocation(amount, toOutstanding(outstanding), { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) });
    const receipt = await nextReceiptNumber(trx, me.buildingId, Number(date.slice(0, 4)));
    const payment = await trx
      .insertInto('payments')
      .values({
        building_id: me.buildingId,
        receipt_number: receipt,
        person_id: personId,
        total_amount: str(amount),
        allocation_mode: 'AUTO',
        payment_method: 'OTHER',
        received_at: new Date(),
        notes: 'خصم من رصيد الساكن عند العمارة',
        kind: 'CREDIT_APPLICATION',
        created_by: me.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('payment_allocations')
      .values(plan.allocations.map((a) => ({ payment_id: payment.id, accounting_month_id: a.monthId, amount: str(a.amount) })))
      .execute();
    await trx
      .insertInto('resident_credit_entries')
      .values({
        building_id: me.buildingId,
        person_id: personId,
        direction: 'OUT',
        kind: 'APPLIED_TO_DUES',
        amount: str(amount),
        source_id: payment.id,
        description: `خصم من مستحقاته (${receipt})`,
        created_by: me.id,
      })
      .execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'payment',
      entityId: payment.id,
      action: 'CREATE',
      newValues: { creditApplied: str(amount), receipt },
    });
    return payment.id;
  });
}

/** ADMIN: pays the resident's credit back in cash (treasury OUT). */
export async function refundCredit(db: Database, me: CurrentUser, personId: string, input: RefundCreditRequest): Promise<void> {
  assertNotFuture(input.date);
  await inTransaction(db, async (trx) => {
    const names = await loadPersons(trx, me.buildingId, [personId]);
    await trx.selectFrom('persons').select('id').where('id', '=', personId).forUpdate().execute();
    const balance = await creditBalance(trx, personId);
    const amount = Money.parse(input.amount);
    if (amount > balance) {
      throw Errors.unprocessable(ErrorCodes.CREDIT_INSUFFICIENT, 'The amount is more than the resident credit', { balance: str(balance) });
    }
    const id = crypto.randomUUID();
    await postEntries(
      trx,
      me,
      [
        {
          account: input.account,
          type: 'CREDIT_REFUND',
          direction: 'OUT',
          amount,
          sourceType: 'CREDIT_REFUND',
          sourceId: id,
          description: `رد مبلغ لـ ${names.get(personId)}${input.notes ? ` — ${input.notes}` : ''}`,
          date: input.date,
        },
      ],
      input,
    );
    await trx
      .insertInto('resident_credit_entries')
      .values({
        building_id: me.buildingId,
        person_id: personId,
        direction: 'OUT',
        kind: 'REFUND',
        amount: str(amount),
        source_id: id,
        description: `اتردّ له نقداً${input.notes ? ` — ${input.notes}` : ''}`,
        created_by: me.id,
      })
      .execute();
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'resident_credit',
      entityId: id,
      action: 'CREATE',
      newValues: { personId, ...input },
    });
  });
}
