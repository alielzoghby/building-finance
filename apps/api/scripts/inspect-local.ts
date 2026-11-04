// One-off maintenance for the LOCAL dev database (apps/api/.data/pglite). Stop the local server first.
// Usage: tsx scripts/inspect-local.ts                 → prints a summary
//        tsx scripts/inspect-local.ts --reset-setup   → puts the building back in setup mode
//        tsx scripts/inspect-local.ts --migrations    → lists applied migrations and key trigger sources
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { PG_TYPE_PARSERS } from '../src/db/client';

const pg = new PGlite('.data/pglite', { extensions: { btree_gist }, parsers: PG_TYPE_PARSERS });
await pg.waitReady;
const q = async (sql: string) => (await pg.query(sql)).rows;

if (process.argv.includes('--reset-setup')) {
  await pg.query(`UPDATE buildings SET setup_status = 'IN_SETUP', setup_completed_at = NULL, setup_completed_by = NULL`);
  console.log('Building set back to IN_SETUP');
}

if (process.argv.includes('--migrations')) {
  console.log('migrations:', await q(`SELECT id, applied_at FROM schema_migrations ORDER BY id`));
  console.log(
    'payment_balance_trg source:',
    await q(`SELECT prosrc FROM pg_proc WHERE proname = 'payment_balance_trg'`),
  );
} else {
  console.log('building:', await q(`SELECT name, setup_status, system_start_date FROM buildings`));
  console.log('months:', await q(`SELECT period_type, year, month, status FROM accounting_months ORDER BY year, month`));
  console.log('counts:', await q(`SELECT (SELECT count(*) FROM persons) AS persons, (SELECT count(*) FROM apartments) AS apartments, (SELECT count(*) FROM monthly_expenses) AS expenses`));
}
await pg.close();
