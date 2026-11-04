import { sql, type Transaction } from 'kysely';
import { Money, todayInTimeZone } from '@bfm/domain';
import { ErrorCodes } from '@bfm/contracts';
import type { AccountType, DB, TreasuryTransactionsTable } from '../../db/types';
import type { CurrentUser } from '../../platform/context';
import { AppError, Errors } from '../../platform/errors';

/**
 * The ledger is the only source of truth for balances (BRD v1.1 §7):
 * balance = SUM(IN) − SUM(OUT). Entries are never updated or deleted; corrections are REVERSAL entries.
 */

export const BUILDING_TZ = 'Africa/Cairo';

export interface OverdraftInput {
  approveOverdraft?: boolean;
  overdraftReason?: string | null;
}

export interface LedgerEntry {
  account: AccountType;
  type: string;
  direction: 'IN' | 'OUT';
  amount: Money;
  sourceType: TreasuryTransactionsTable['source_type'];
  sourceId: string | null;
  description: string;
  /** Calendar date of the movement (building timezone). */
  date: string;
  dueMonthId?: string | null;
  transferGroupId?: string | null;
  reversesId?: string | null;
}

export function today(): string {
  return todayInTimeZone(BUILDING_TZ);
}

export function assertNotFuture(date: string) {
  if (date > today()) {
    throw Errors.unprocessable(ErrorCodes.DATE_IN_FUTURE, 'The date cannot be in the future');
  }
}

/** Timestamp for a calendar date: now for today, otherwise 10:00 UTC (12:00/13:00 Cairo — same date). */
export function instantFor(date: string): Date {
  return date === today() ? new Date() : new Date(`${date}T10:00:00Z`);
}

export async function accountIds(trx: Transaction<DB>, buildingId: string): Promise<Record<AccountType, string>> {
  const rows = await trx.selectFrom('financial_accounts').select(['id', 'account_type']).where('building_id', '=', buildingId).execute();
  const out = Object.fromEntries(rows.map((r) => [r.account_type, r.id])) as Record<AccountType, string>;
  if (!out.OPERATING || !out.RESERVE) throw new Error('financial accounts are missing for building');
  return out;
}

export async function balanceOf(trx: Transaction<DB>, accountId: string): Promise<Money> {
  const r = await trx.selectFrom('v_account_balances').select('balance').where('account_id', '=', accountId).executeTakeFirstOrThrow();
  return Money.parse(r.balance);
}

/** The REGULAR month matching a calendar date, if it was created. */
export async function monthIdForDate(trx: Transaction<DB>, buildingId: string, date: string): Promise<string | null> {
  const r = await trx
    .selectFrom('accounting_months')
    .select('id')
    .where('building_id', '=', buildingId)
    .where('period_type', '=', 'REGULAR')
    .where('year', '=', Number(date.slice(0, 4)))
    .where('month', '=', Number(date.slice(5, 7)))
    .executeTakeFirst();
  return r?.id ?? null;
}

const accountLabel: Record<AccountType, string> = { OPERATING: 'الرصيد التشغيلي', RESERVE: 'الحصالة' };

/**
 * Posts entries atomically. Accounts are locked (in a fixed order, to avoid deadlocks) before balances
 * are checked. If an account goes (or stays) negative because of these entries, an ADMIN must approve
 * it explicitly; an overdraft_approvals row is then linked to that account's OUT entries.
 */
export async function postEntries(
  trx: Transaction<DB>,
  me: CurrentUser,
  entries: LedgerEntry[],
  overdraft: OverdraftInput = {},
): Promise<string[]> {
  if (entries.length === 0) return [];
  const ids = await accountIds(trx, me.buildingId);
  const touched = [...new Set(entries.map((e) => e.account))].sort();
  for (const acc of touched) {
    await sql`SELECT id FROM financial_accounts WHERE id = ${ids[acc]} FOR UPDATE`.execute(trx);
  }

  const approvals = new Map<AccountType, string>();
  for (const acc of touched) {
    const net = Money.sum(entries.filter((e) => e.account === acc).map((e) => (e.direction === 'IN' ? e.amount : Money.subtract(Money.zero, e.amount))));
    if (net >= 0) continue;
    const before = await balanceOf(trx, ids[acc]);
    const after = Money.add(before, net);
    if (after >= 0) continue;
    if (!(me.role === 'ADMIN' && overdraft.approveOverdraft && overdraft.overdraftReason)) {
      throw new AppError(
        ErrorCodes.OVERDRAFT_REQUIRES_APPROVAL,
        422,
        `${accountLabel[acc]} has insufficient funds; an admin must approve a negative balance`,
        { account: acc, balance: Money.toDecimalString(before), after: Money.toDecimalString(after) },
      );
    }
    const approval = await trx
      .insertInto('overdraft_approvals')
      .values({ account_id: ids[acc], resulting_balance: Money.toDecimalString(after), reason: overdraft.overdraftReason, approved_by: me.id })
      .returning('id')
      .executeTakeFirstOrThrow();
    approvals.set(acc, approval.id);
  }

  const monthCache = new Map<string, string | null>();
  const inserted: string[] = [];
  for (const e of entries) {
    if (!monthCache.has(e.date)) monthCache.set(e.date, await monthIdForDate(trx, me.buildingId, e.date));
    const row = await trx
      .insertInto('treasury_transactions')
      .values({
        account_id: ids[e.account],
        accounting_month_id: monthCache.get(e.date) ?? null,
        due_month_id: e.dueMonthId ?? null,
        transaction_type: e.type,
        direction: e.direction,
        amount: Money.toDecimalString(e.amount),
        source_type: e.sourceType,
        source_id: e.sourceId,
        transfer_group_id: e.transferGroupId ?? null,
        reverses_transaction_id: e.reversesId ?? null,
        overdraft_approval_id: e.direction === 'OUT' ? (approvals.get(e.account) ?? null) : null,
        description: e.description,
        occurred_at: instantFor(e.date),
        created_by: me.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    inserted.push(row.id);
  }
  return inserted;
}

/** Reverses every not-yet-reversed entry linked to a source (mirror entries, same account and amount). */
export async function reverseEntriesOf(
  trx: Transaction<DB>,
  me: CurrentUser,
  sourceId: string,
  sourceTypes: TreasuryTransactionsTable['source_type'][],
  description: string,
  overdraft: OverdraftInput = {},
) {
  const rows = await trx
    .selectFrom('treasury_transactions as t')
    .innerJoin('financial_accounts as a', 'a.id', 't.account_id')
    .select(['t.id', 'a.account_type', 't.direction', 't.amount', 't.due_month_id', 't.source_type'])
    .where('t.source_id', '=', sourceId)
    .where('t.source_type', 'in', sourceTypes)
    .where('t.reverses_transaction_id', 'is', null)
    .where(({ not, exists, selectFrom }) =>
      not(exists(selectFrom('treasury_transactions as r').select('r.id').whereRef('r.reverses_transaction_id', '=', 't.id'))),
    )
    .execute();
  const date = today();
  await postEntries(
    trx,
    me,
    rows.map((r) => ({
      account: r.account_type,
      type: 'REVERSAL',
      direction: r.direction === 'IN' ? ('OUT' as const) : ('IN' as const),
      amount: Money.parse(r.amount),
      sourceType: r.source_type,
      sourceId,
      description,
      date,
      dueMonthId: r.due_month_id,
      reversesId: r.id,
    })),
    overdraft,
  );
}
