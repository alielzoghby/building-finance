// Downloads a full backup to a file.
// Usage: DATABASE_URL=postgres://... npm run backup -w @bfm/api -- --out backup.json
//        npm run backup -w @bfm/api -- --pglite .data/pglite --out backup.json
import { existsSync, writeFileSync } from 'node:fs';
import { createBackup, recordBackup } from '../src/modules/backup/service';
import { argValue, openTarget, userPath } from './db-target';

async function main() {
  const out = userPath(argValue('--out') ?? `building-finance-backup-${new Date().toISOString().slice(0, 10)}.json`);
  const dir = argValue('--pglite');
  if (dir && !existsSync(userPath(dir))) throw new Error(`No local database at ${userPath(dir)}`);
  const target = await openTarget();
  try {
    const text = await createBackup(target.db);
    writeFileSync(out, text, 'utf8');
    // Older databases (before migration 0011) have no backup log; the file is still valid.
    await recordBackup(target.db, 'MANUAL', Buffer.byteLength(text), out, null).catch(() => console.warn('(backup not logged: run the migrations first)'));
    console.log(`Backup of ${target.label} written to ${out} (${(Buffer.byteLength(text) / 1024).toFixed(1)} KB)`);
  } finally {
    await target.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
