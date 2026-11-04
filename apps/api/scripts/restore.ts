// Restores a backup file into an EMPTY database (a new Neon project/branch, or a new local folder).
// Applies the backup's migrations first, restores and verifies (row counts + balances), then applies
// any newer migrations. Nothing is written if the verification fails.
// Usage: DATABASE_URL=postgres://... npm run restore -w @bfm/api -- --file backup.json
//        npm run restore -w @bfm/api -- --pglite .data/pglite-restored --file backup.json
import { readFileSync } from 'node:fs';
import { applyMigrations } from '../src/db/migrations';
import { loadMigrations } from '../src/db/load-migrations';
import { restoreBackup, type BackupFile } from '../src/modules/backup/service';
import { argValue, openTarget, userPath } from './db-target';

async function main() {
  const file = argValue('--file');
  if (!file) throw new Error('Pass --file <backup.json>');
  const backup = JSON.parse(readFileSync(userPath(file), 'utf8')) as BackupFile;
  const all = loadMigrations();
  const known = new Set(all.map((m) => m.id));
  const unknown = backup.migrations.filter((id) => !known.has(id));
  if (unknown.length) throw new Error(`The backup needs newer code (unknown migrations: ${unknown.join(', ')})`);

  const target = await openTarget();
  try {
    await applyMigrations(target.executor, all.filter((m) => backup.migrations.includes(m.id)));
    const summary = await restoreBackup(target.db, backup);
    const rows = Object.values(summary.rowCounts).reduce((a, b) => a + b, 0);
    console.log(`Restored ${rows} rows into ${target.label}; balances verified.`);
    const newer = await applyMigrations(target.executor, all);
    if (newer.length) console.log(`Applied newer migrations: ${newer.join(', ')}`);
  } finally {
    await target.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
