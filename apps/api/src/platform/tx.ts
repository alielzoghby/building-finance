import type { Kysely, Transaction } from 'kysely';
import type { DB } from '../db/types';

/**
 * Runs `fn` in a transaction. If `db` is already a transaction, it is reused,
 * so services can be composed inside a larger atomic operation (e.g. idempotent requests).
 */
export function inTransaction<T>(db: Kysely<DB>, fn: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
  if (db.isTransaction) return fn(db as Transaction<DB>);
  return db.transaction().execute(fn);
}
