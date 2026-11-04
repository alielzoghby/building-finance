import { Money, addDays } from '@bfm/domain';
import {
  ErrorCodes,
  type LedgerEntryDto,
  type ManualOperationRequest,
  type SetAccountOpeningRequest,
  type TransferRequest,
  type TreasuryDto,
} from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { AccountType } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';
import { accountIds, assertNotFuture, postEntries } from './ledger';

export async function getTreasury(db: Database, buildingId: string): Promise<TreasuryDto> {
  const balances = await db.selectFrom('v_account_balances').selectAll().where('building_id', '=', buildingId).orderBy('account_type').execute();
  const openings = await db
    .selectFrom('treasury_transactions as t')
    .innerJoin('financial_accounts as a', 'a.id', 't.account_id')
    .select(['a.account_type', 't.direction', 't.amount'])
    .where('a.building_id', '=', buildingId)
    .where('t.transaction_type', '=', 'OPENING_BALANCE')
    .execute();
  const b = await db.selectFrom('buildings').select('setup_status').where('id', '=', buildingId).executeTakeFirstOrThrow();
  return {
    accounts: balances.map((x) => ({
      accountId: x.account_id,
      accountType: x.account_type,
      name: x.name,
      balance: x.balance,
      openingBalance: Money.toDecimalString(
        Money.sum(
          openings
            .filter((o) => o.account_type === x.account_type)
            .map((o) => (o.direction === 'IN' ? Money.parse(o.amount) : Money.subtract(Money.zero, Money.parse(o.amount)))),
        ),
      ),
    })),
    openingReasonRequired: b.setup_status === 'COMPLETED',
  };
}

export async function getLedger(db: Database, buildingId: string, filter: { account?: AccountType; limit?: number }): Promise<LedgerEntryDto[]> {
  let q = db
    .selectFrom('treasury_transactions as t')
    .innerJoin('financial_accounts as a', 'a.id', 't.account_id')
    .leftJoin('app_users as u', 'u.id', 't.created_by')
    .select([
      't.id',
      'a.account_type',
      't.transaction_type',
      't.direction',
      't.amount',
      't.description',
      't.occurred_at',
      't.source_type',
      't.source_id',
      't.reverses_transaction_id',
      't.overdraft_approval_id',
      'u.full_name',
      ({ exists, selectFrom }) =>
        exists(selectFrom('treasury_transactions as r').select('r.id').whereRef('r.reverses_transaction_id', '=', 't.id')).as('reversed'),
    ])
    .where('a.building_id', '=', buildingId);
  if (filter.account) q = q.where('a.account_type', '=', filter.account);
  const rows = await q.orderBy('t.occurred_at', 'desc').orderBy('t.created_at', 'desc').limit(filter.limit ?? 100).execute();
  return rows.map((r) => ({
    id: r.id,
    account: r.account_type,
    type: r.transaction_type,
    direction: r.direction,
    amount: r.amount,
    description: r.description,
    occurredAt: r.occurred_at.toISOString(),
    sourceType: r.source_type,
    sourceId: r.source_id,
    reversed: Boolean(r.reversed),
    isReversal: r.reverses_transaction_id !== null,
    overdraft: r.overdraft_approval_id !== null,
    createdByName: r.full_name,
  }));
}

/** ADMIN: manual deposit (IN) or withdrawal (OUT), with a description. */
export async function manualOperation(db: Database, me: CurrentUser, input: ManualOperationRequest) {
  assertNotFuture(input.date);
  await inTransaction(db, async (trx) => {
    const id = crypto.randomUUID();
    await postEntries(
      trx,
      me,
      [
        {
          account: input.account,
          type: input.kind === 'DEPOSIT' ? 'MANUAL_DEPOSIT' : 'MANUAL_WITHDRAWAL',
          direction: input.kind === 'DEPOSIT' ? 'IN' : 'OUT',
          amount: Money.parse(input.amount),
          sourceType: 'MANUAL',
          sourceId: id,
          description: input.description,
          date: input.date,
        },
      ],
      input,
    );
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'treasury_operation',
      entityId: id,
      action: 'CREATE',
      newValues: { ...input },
      reason: input.description,
    });
  });
}

/** ADMIN: internal transfer → OUT + IN linked by transfer_group_id; not income or expense. */
export async function transfer(db: Database, me: CurrentUser, input: TransferRequest, type = 'TRANSFER') {
  assertNotFuture(input.date);
  await inTransaction(db, async (trx) => {
    const group = crypto.randomUUID();
    const amount = Money.parse(input.amount);
    const common = { type, amount, sourceType: 'TRANSFER' as const, sourceId: group, description: input.description, date: input.date, transferGroupId: group };
    await postEntries(trx, me, [{ ...common, account: input.from, direction: 'OUT' }, { ...common, account: input.to, direction: 'IN' }], input);
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'treasury_transfer',
      entityId: group,
      action: 'CREATE',
      newValues: { ...input },
      reason: input.description,
    });
  });
}

/** ADMIN: set an account's opening balance to `amount` (posts the difference). Reason required after setup. */
export async function setAccountOpening(db: Database, me: CurrentUser, account: AccountType, input: SetAccountOpeningRequest) {
  await inTransaction(db, async (trx) => {
    const b = await trx.selectFrom('buildings').select(['setup_status', 'system_start_date']).where('id', '=', me.buildingId).forShare().executeTakeFirstOrThrow();
    if (b.setup_status === 'COMPLETED' && !input.reason) {
      throw Errors.unprocessable(ErrorCodes.REASON_REQUIRED, 'Changing an opening balance after setup requires a reason');
    }
    const ids = await accountIds(trx, me.buildingId);
    const rows = await trx
      .selectFrom('treasury_transactions')
      .select(['direction', 'amount'])
      .where('account_id', '=', ids[account])
      .where('transaction_type', '=', 'OPENING_BALANCE')
      .execute();
    const current = Money.sum(rows.map((r) => (r.direction === 'IN' ? Money.parse(r.amount) : Money.subtract(Money.zero, Money.parse(r.amount)))));
    const delta = Money.subtract(Money.parse(input.amount), current);
    if (Money.isZero(delta)) return;
    const id = crypto.randomUUID();
    const reason = input.reason ?? 'رصيد افتتاحي';
    await postEntries(
      trx,
      me,
      [
        {
          account,
          type: 'OPENING_BALANCE',
          direction: delta > 0 ? 'IN' : 'OUT',
          amount: delta > 0 ? delta : Money.subtract(Money.zero, delta),
          sourceType: 'OPENING',
          sourceId: id,
          description: reason,
          // Opening balances are the money held before the system started.
          date: addDays(b.system_start_date, -1),
        },
      ],
      input,
    );
    await writeAudit(trx, {
      buildingId: me.buildingId,
      userId: me.id,
      entityType: 'treasury_opening',
      entityId: id,
      action: 'CREATE',
      oldValues: { account, opening: Money.toDecimalString(current) },
      newValues: { account, opening: input.amount },
      reason,
    });
  });
}

