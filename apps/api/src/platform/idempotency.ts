import { sql, type Kysely, type Transaction } from 'kysely';
import { ErrorCodes } from '@bfm/contracts';
import type { DB } from '../db/types';
import { sha256Hex } from './crypto';
import { AppError, Errors } from './errors';

export interface IdempotentResult<T> {
  status: number;
  body: T;
  /** True when the stored response of an earlier identical request was returned. */
  replayed: boolean;
}

const KEY_RE = /^[A-Za-z0-9_-]{8,100}$/;

export function validateIdempotencyKey(key: string | undefined, required: boolean): string | null {
  if (!key) {
    if (required) {
      throw new AppError(ErrorCodes.IDEMPOTENCY_KEY_REQUIRED, 400, 'Idempotency-Key header is required');
    }
    return null;
  }
  if (!KEY_RE.test(key)) throw Errors.validation([{ path: 'Idempotency-Key', message: 'invalid key' }]);
  return key;
}

/**
 * Runs `work` inside a transaction exactly once per (userId, key).
 * - The first request inserts the key, runs the work and stores the response in the same transaction.
 * - A concurrent duplicate blocks on the primary key until the first one commits, then replays its response.
 * - The same key with a different request body is rejected.
 * - If the work fails, everything (including the key) is rolled back, so the client can retry.
 */
export async function runIdempotent<T>(
  db: Kysely<DB>,
  params: { userId: string; key: string | null; operation: string; requestBody: unknown },
  work: (trx: Transaction<DB>) => Promise<{ status: number; body: T }>,
): Promise<IdempotentResult<T>> {
  if (params.key === null) {
    const result = await db.transaction().execute(work);
    return { ...result, replayed: false };
  }
  const key = params.key;
  const requestHash = await sha256Hex(`${params.operation}:${JSON.stringify(params.requestBody ?? null)}`);

  return db.transaction().execute(async (trx) => {
    const inserted = await trx
      .insertInto('idempotency_keys')
      .values({
        user_id: params.userId,
        key,
        operation: params.operation,
        request_hash: requestHash,
        response_status: null,
        response_body: null,
      })
      .onConflict((oc) => oc.columns(['user_id', 'key']).doNothing())
      .returning(sql<number>`1`.as('ok'))
      .executeTakeFirst();

    if (!inserted) {
      const existing = await trx
        .selectFrom('idempotency_keys')
        .selectAll()
        .where('user_id', '=', params.userId)
        .where('key', '=', key)
        .executeTakeFirstOrThrow();
      if (existing.request_hash !== requestHash || existing.operation !== params.operation) {
        throw new AppError(
          ErrorCodes.IDEMPOTENCY_KEY_REUSED,
          422,
          'Idempotency-Key was already used for a different request',
        );
      }
      return {
        status: existing.response_status ?? 200,
        body: existing.response_body as T,
        replayed: true,
      };
    }

    const result = await work(trx);
    await trx
      .updateTable('idempotency_keys')
      .set({ response_status: result.status, response_body: JSON.stringify(result.body) })
      .where('user_id', '=', params.userId)
      .where('key', '=', key)
      .execute();
    return { ...result, replayed: false };
  });
}
