// Applies pending migrations to the database in DATABASE_URL (Neon: use the direct, non-pooled URL).
// Usage: DATABASE_URL=postgres://... npm run migrate -w @bfm/api
import pg from 'pg';
import { applyMigrations } from '../src/db/migrations';
import { loadMigrations } from '../src/db/load-migrations';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const applied = await applyMigrations(
      {
        exec: async (sql) => {
          await client.query(sql);
        },
        query: async <T>(sql: string, params?: unknown[]) => (await client.query(sql, params)).rows as T[],
      },
      loadMigrations(),
    );
    console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
