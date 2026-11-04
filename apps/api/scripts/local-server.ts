// Local API server for development and manual testing — no Cloudflare or Neon account needed.
// Uses PGlite (real Postgres in WASM) persisted to apps/api/.data/pglite.
// Usage: npm run api:local   (from the repo root)
import { serve } from '@hono/node-server';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { mkdirSync } from 'node:fs';
import { createApp } from '../src/app';
import { PG_TYPE_PARSERS } from '../src/db/client';
import { applyMigrations } from '../src/db/migrations';
import { loadMigrations } from '../src/db/load-migrations';
import { createPgliteDatabase } from '../src/db/pglite-dialect';
import { loadConfig } from '../src/platform/config';

const PORT = Number(process.env.PORT ?? 8787);
const DATA_DIR = process.env.PGLITE_DIR ?? '.data/pglite';

async function main() {
  mkdirSync(DATA_DIR, { recursive: true });
  const pg = new PGlite(DATA_DIR, { extensions: { btree_gist }, parsers: PG_TYPE_PARSERS });
  await pg.waitReady;
  const applied = await applyMigrations(
    {
      exec: async (sql) => {
        await pg.exec(sql);
      },
      query: async <T>(sql: string, params?: unknown[]) => (await pg.query<T>(sql, params)).rows,
    },
    loadMigrations(),
  );
  if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);

  const config = loadConfig({
    JWT_SECRET: process.env.JWT_SECRET ?? 'local-dev-secret-local-dev-secret-0000',
    BOOTSTRAP_TOKEN: process.env.BOOTSTRAP_TOKEN ?? 'local-bootstrap-token',
    PBKDF2_ITERATIONS: process.env.PBKDF2_ITERATIONS,
  });
  const db = createPgliteDatabase(pg);
  const app = createApp({ resolve: () => ({ db, config }), logError: (err) => console.error(err) });

  serve({ fetch: app.fetch, port: PORT }, () => {
    console.log(`API on http://localhost:${PORT}  (data: ${DATA_DIR})`);
    console.log(`Bootstrap token: ${config.bootstrapToken}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
