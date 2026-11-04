import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/types';

class DryRunRollback<T> extends Error {
  constructor(readonly result: T) {
    super('dry-run rollback');
  }
}

/**
 * Runs `work` in a transaction. With `dryRun`, every deferred constraint is checked immediately
 * (so commit-time errors still surface) and the transaction is then rolled back, returning the
 * result — used by "review before confirm" screens (e.g. payment re-allocation previews).
 */
export async function maybeDryRun<T>(db: Kysely<DB>, dryRun: boolean, work: (trx: Kysely<DB>) => Promise<T>): Promise<T> {
  if (!dryRun) return work(db);
  try {
    await db.transaction().execute(async (trx) => {
      const result = await work(trx);
      await sql`SET CONSTRAINTS ALL IMMEDIATE`.execute(trx);
      throw new DryRunRollback(result);
    });
  } catch (err) {
    if (err instanceof DryRunRollback) return err.result as T;
    throw err;
  }
  throw new Error('unreachable');
}

export function isDryRun(query: string | undefined): boolean {
  return query === '1' || query === 'true';
}
