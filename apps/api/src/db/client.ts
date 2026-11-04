import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DB } from './types';

const PG_DATE_OID = 1082;

// Return DATE columns as "YYYY-MM-DD" strings. Parsing them into JS Date objects
// would shift the day depending on the host timezone.
pg.types.setTypeParser(PG_DATE_OID, (value: string) => value);
// NUMERIC stays a string (node-postgres default) so money is never converted to a float.
// Kept explicit here so the PGlite setup (tests, local server) can mirror it.
export const PG_TYPE_PARSERS = {
  1082: (value: string) => value, // DATE
  1700: (value: string) => value, // NUMERIC
};

export type Database = Kysely<DB>;

/**
 * Creates a Kysely instance over node-postgres.
 * On Cloudflare Workers the connection string comes from the Hyperdrive binding,
 * which does the real pooling. Create one instance per request and destroy it afterwards.
 */
export function createPgDatabase(connectionString: string): Database {
  const pool = new pg.Pool({ connectionString, max: 5 });
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
