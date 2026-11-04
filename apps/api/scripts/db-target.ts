// Opens the database given on the command line: DATABASE_URL (Neon — use the direct, non-pooled URL)
// or --pglite <dir> (the local development database).
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { resolve } from 'node:path';
import pg from 'pg';
import { PG_TYPE_PARSERS, createPgDatabase, type Database } from '../src/db/client';
import type { SqlExecutor } from '../src/db/migrations';
import { createPgliteDatabase } from '../src/db/pglite-dialect';

export interface Target {
  db: Database;
  executor: SqlExecutor;
  label: string;
  close: () => Promise<void>;
}

/**
 * Paths on the command line are relative to where the user ran npm (INIT_CWD), not to apps/api,
 * so `npm run db:backup -- --pglite apps/api/.data/pglite` works from the repo root.
 */
export function userPath(p: string): string {
  return resolve(process.env.INIT_CWD ?? process.cwd(), p);
}

export function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export async function openTarget(): Promise<Target> {
  const dirArg = argValue('--pglite');
  if (dirArg) {
    const dir = userPath(dirArg);
    const lite = new PGlite(dir, { extensions: { btree_gist }, parsers: PG_TYPE_PARSERS });
    await lite.waitReady;
    return {
      db: createPgliteDatabase(lite),
      executor: {
        exec: async (s) => void (await lite.exec(s)),
        query: async <T>(s: string, p?: unknown[]) => (await lite.query<T>(s, p)).rows,
      },
      label: `PGlite ${dir}`,
      close: () => lite.close(),
    };
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL (Neon direct URL) or pass --pglite <dir>');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const db = createPgDatabase(url);
  return {
    db,
    executor: {
      exec: async (s) => void (await client.query(s)),
      query: async <T>(s: string, p?: unknown[]) => (await client.query(s, p)).rows as T[],
    },
    label: new URL(url).host,
    close: async () => {
      await client.end();
      await db.destroy();
    },
  };
}
