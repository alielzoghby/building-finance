import { sql, type Kysely } from 'kysely';
import type { BackupStatusDto } from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { DB } from '../../db/types';

/**
 * Full logical backup (approved 2026-11-04): every table as JSON, in foreign-key order, plus a summary
 * (row counts and account balances) that a restore must reproduce exactly.
 *
 * The rows are serialised by Postgres (`json_agg(...)::text`) and only concatenated here, so building a
 * backup costs almost no Worker CPU.
 */
export const BACKUP_FORMAT = 'bfm-backup';
export const BACKUP_VERSION = 1;
/** Not backed up: login sessions (useless after a restore, and sensitive). */
export const EXCLUDED_TABLES = ['user_sessions'];

export interface BackupSummary {
  rowCounts: Record<string, number>;
  balances: Record<string, string>;
}

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: string;
  migrations: string[];
  order: string[];
  summary: BackupSummary;
  tables: Record<string, Record<string, unknown>[]>;
}

type Executor = Kysely<DB>;

export interface LoadPlan {
  /** Parents before children. */
  order: string[];
  /**
   * Nullable foreign-key columns that point to a table loaded later (cycles such as
   * buildings.created_by → app_users → buildings): loaded as NULL, then set by an UPDATE.
   */
  deferred: Record<string, string[]>;
  /** Primary-key columns per table (to match rows in that UPDATE). */
  keys: Record<string, string[]>;
}

/** User tables in the public schema (not schema_migrations) and the order to load them in. */
export async function loadPlan(db: Executor): Promise<LoadPlan> {
  const tables = (
    await sql<{ name: string }>`
      SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_migrations'
       ORDER BY c.relname`.execute(db)
  ).rows.map((r) => r.name);
  const fks = (
    await sql<{ child: string; parent: string; cols: string[]; nullable: boolean }>`
      SELECT cc.relname AS child, pc.relname AS parent,
             array_agg(a.attname::text ORDER BY a.attnum) AS cols, bool_and(NOT a.attnotnull) AS nullable
        FROM pg_constraint k
        JOIN pg_class cc ON cc.oid = k.conrelid
        JOIN pg_class pc ON pc.oid = k.confrelid
        JOIN pg_namespace n ON n.oid = cc.relnamespace
        JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
       WHERE k.contype = 'f' AND n.nspname = 'public' AND cc.relname <> pc.relname
       GROUP BY k.oid, cc.relname, pc.relname`.execute(db)
  ).rows;
  const keyRows = (
    await sql<{ tbl: string; cols: string[] }>`
      SELECT c.relname AS tbl, array_agg(a.attname::text ORDER BY a.attnum) AS cols
        FROM pg_constraint k
        JOIN pg_class c ON c.oid = k.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
       WHERE k.contype = 'p' AND n.nspname = 'public'
       GROUP BY c.relname`.execute(db)
  ).rows;

  const pending = new Map(tables.map((t) => [t, fks.filter((f) => f.child === t && tables.includes(f.parent))]));
  const deferred: Record<string, string[]> = {};
  const done = new Set<string>();
  const order: string[] = [];
  while (order.length < tables.length) {
    const left = tables.filter((t) => !done.has(t));
    const unmet = (t: string) => pending.get(t)!.filter((f) => !done.has(f.parent));
    let ready = left.filter((t) => unmet(t).length === 0);
    if (!ready.length) {
      // Break a cycle: load the table whose missing parents are all optional, deferring those columns.
      const breakable = left.filter((t) => unmet(t).every((f) => f.nullable)).sort((a, b) => unmet(a).length - unmet(b).length);
      const pick = breakable[0];
      if (!pick) throw new Error(`Foreign-key cycle with required columns between: ${left.join(', ')}`);
      deferred[pick] = [...(deferred[pick] ?? []), ...unmet(pick).flatMap((f) => f.cols)];
      ready = [pick];
    }
    for (const t of ready) {
      done.add(t);
      order.push(t);
    }
  }
  return { order, deferred, keys: Object.fromEntries(keyRows.map((r) => [r.tbl, r.cols])) };
}

async function hasColumn(db: Executor, table: string, column: string): Promise<boolean> {
  const r = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}`.execute(db);
  return r.rows[0]!.n > 0;
}

export async function summarize(db: Executor, tables: string[]): Promise<BackupSummary> {
  const rowCounts: Record<string, number> = {};
  for (const t of tables) {
    rowCounts[t] = (await sql<{ n: number }>`SELECT count(*)::int AS n FROM ${sql.table(t)}`.execute(db)).rows[0]!.n;
  }
  const balances: Record<string, string> = {};
  for (const b of (await sql<{ account_id: string; balance: string }>`SELECT account_id, balance::text AS balance FROM v_account_balances ORDER BY account_id`.execute(db)).rows) {
    balances[b.account_id] = b.balance;
  }
  return { rowCounts, balances };
}

/** Builds the backup file as a JSON string. */
export async function createBackup(db: Database): Promise<string> {
  // One snapshot for every table (REPEATABLE READ) so the backup is consistent.
  return db.transaction().setIsolationLevel('repeatable read').execute(async (trx) => {
    const { order } = await loadPlan(trx);
    const migrations = (await sql<{ id: string }>`SELECT id FROM schema_migrations ORDER BY id`.execute(trx)).rows.map((r) => r.id);
    const summary = await summarize(trx, order);
    for (const t of EXCLUDED_TABLES) summary.rowCounts[t] = 0;
    const parts: string[] = [];
    for (const t of order) {
      if (EXCLUDED_TABLES.includes(t)) {
        parts.push(`${JSON.stringify(t)}:[]`);
        continue;
      }
      // created_at keeps self-references (e.g. a reversal after its original entry) in a natural order.
      const orderBy = (await hasColumn(trx, t, 'created_at')) ? sql`ORDER BY x.created_at` : sql``;
      const r = await sql<{ rows: string }>`SELECT coalesce(json_agg(x ${orderBy})::text, '[]') AS rows FROM ${sql.table(t)} x`.execute(trx);
      parts.push(`${JSON.stringify(t)}:${r.rows[0]!.rows}`);
    }
    const head = { format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: new Date().toISOString(), migrations, order, summary };
    return `${JSON.stringify(head).slice(0, -1)},"tables":{${parts.join(',')}}}`;
  });
}

export class RestoreError extends Error {}

/**
 * Restores a backup into an EMPTY database whose migrations are exactly the backup's. Everything runs in
 * one transaction: user triggers are disabled while loading (the data was already valid when it was backed
 * up), foreign keys and CHECK constraints still apply, and the summary is verified before committing.
 */
export async function restoreBackup(db: Database, backup: BackupFile): Promise<BackupSummary> {
  if (backup.format !== BACKUP_FORMAT || backup.version !== BACKUP_VERSION) throw new RestoreError('Not a building-finance backup file');
  return db.transaction().execute(async (trx) => {
    const migrations = (await sql<{ id: string }>`SELECT id FROM schema_migrations ORDER BY id`.execute(trx)).rows.map((r) => r.id);
    if (migrations.join(',') !== backup.migrations.join(',')) {
      throw new RestoreError(`The database migrations (${migrations.at(-1)}) do not match the backup (${backup.migrations.at(-1)})`);
    }
    const { order, deferred, keys } = await loadPlan(trx);
    for (const t of order) {
      const n = (await sql<{ n: number }>`SELECT count(*)::int AS n FROM ${sql.table(t)}`.execute(trx)).rows[0]!.n;
      if (n > 0) throw new RestoreError(`The target database is not empty (table ${t} has rows)`);
    }
    const missing = backup.order.filter((t) => !order.includes(t));
    if (missing.length) throw new RestoreError(`Unknown tables in the backup: ${missing.join(', ')}`);

    for (const t of order) await sql`ALTER TABLE ${sql.table(t)} DISABLE TRIGGER USER`.execute(trx);
    for (const t of order) {
      const rows = backup.tables[t] ?? [];
      if (!rows.length) continue;
      const later = deferred[t] ?? [];
      const firstPass = later.length ? rows.map((r) => ({ ...r, ...Object.fromEntries(later.map((c) => [c, null])) })) : rows;
      await sql`INSERT INTO ${sql.table(t)} SELECT * FROM json_populate_recordset(NULL::${sql.table(t)}, ${JSON.stringify(firstPass)}::json)`.execute(trx);
    }
    // Second pass for the columns that pointed to tables loaded later.
    for (const [t, cols] of Object.entries(deferred)) {
      const rows = backup.tables[t] ?? [];
      const pk = keys[t];
      if (!rows.length) continue;
      if (!pk?.length) throw new RestoreError(`Table ${t} has no primary key`);
      const set = sql.join(cols.map((c) => sql`${sql.ref(c)} = v.${sql.ref(c)}`));
      const match = sql.join(pk.map((c) => sql`x.${sql.ref(c)} = v.${sql.ref(c)}`), sql` AND `);
      await sql`UPDATE ${sql.table(t)} x SET ${set} FROM json_populate_recordset(NULL::${sql.table(t)}, ${JSON.stringify(rows)}::json) v WHERE ${match}`.execute(trx);
    }
    for (const t of order) await sql`ALTER TABLE ${sql.table(t)} ENABLE TRIGGER USER`.execute(trx);

    // Serial columns (if any) continue after the restored values.
    const seqs = (
      await sql<{ tbl: string; col: string }>`
        SELECT table_name AS tbl, column_name AS col FROM information_schema.columns
         WHERE table_schema = 'public' AND column_default LIKE 'nextval(%'`.execute(trx)
    ).rows;
    for (const s of seqs) {
      await sql`SELECT setval(pg_get_serial_sequence(${s.tbl}, ${s.col}), coalesce((SELECT max(${sql.ref(s.col)}) FROM ${sql.table(s.tbl)}), 0) + 1, false)`.execute(trx);
    }

    const after = await summarize(trx, order);
    const expected = backup.summary;
    for (const t of order) {
      if ((after.rowCounts[t] ?? 0) !== (expected.rowCounts[t] ?? 0)) {
        throw new RestoreError(`Row count mismatch in ${t}: ${after.rowCounts[t]} ≠ ${expected.rowCounts[t]}`);
      }
    }
    if (JSON.stringify(after.balances) !== JSON.stringify(expected.balances)) throw new RestoreError('Account balances do not match the backup');
    return after;
  });
}

const DAY = 24 * 60 * 60 * 1000;

export async function recordBackup(db: Database, kind: 'AUTO' | 'MANUAL', sizeBytes: number, storageKey: string | null, userId: string | null) {
  await db.insertInto('backup_runs').values({ kind, size_bytes: sizeBytes, storage_key: storageKey, created_by: userId }).execute();
}

export async function lastBackupAt(db: Database): Promise<Date | null> {
  const r = await db.selectFrom('backup_runs').select('created_at').orderBy('created_at', 'desc').limit(1).executeTakeFirst();
  return r?.created_at ?? null;
}

/** No backup during the last 7 days. */
export const isOverdue = (last: Date | null, now = Date.now()) => !last || now - last.getTime() > 7 * DAY;

export async function getBackupStatus(db: Database, autoEnabled: boolean): Promise<BackupStatusDto> {
  const runs = await db
    .selectFrom('backup_runs as b')
    .leftJoin('app_users as u', 'u.id', 'b.created_by')
    .select(['b.id', 'b.kind', 'b.size_bytes', 'b.created_at', 'u.full_name'])
    .orderBy('b.created_at', 'desc')
    .limit(10)
    .execute();
  const last = runs[0]?.created_at ?? null;
  return {
    runs: runs.map((r) => ({ id: r.id, kind: r.kind, sizeBytes: r.size_bytes, createdAt: r.created_at.toISOString(), createdByName: r.full_name })),
    lastBackupAt: last?.toISOString() ?? null,
    overdue: isOverdue(last),
    autoEnabled,
  };
}

/** Minimal R2 surface used by the daily backup (keeps this module testable without Workers types). */
export interface BackupBucket {
  put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  list(options?: { prefix?: string; cursor?: string }): Promise<{ objects: { key: string }[]; truncated: boolean; cursor?: string }>;
  delete(keys: string | string[]): Promise<void>;
}

export const KEEP_DAYS = 30;

/** Daily automatic backup to R2 (Cron Trigger). Keeps the last 30 days. */
export async function runAutoBackup(db: Database, bucket: BackupBucket, now = new Date()): Promise<string> {
  const text = await createBackup(db);
  const key = `backups/${now.toISOString().slice(0, 10)}.json`;
  await bucket.put(key, text, { httpMetadata: { contentType: 'application/json' } });
  await recordBackup(db, 'AUTO', new TextEncoder().encode(text).length, key, null);

  const cutoff = new Date(now.getTime() - KEEP_DAYS * DAY).toISOString().slice(0, 10);
  const old: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: 'backups/', cursor });
    for (const o of page.objects) {
      const day = o.key.slice('backups/'.length, 'backups/'.length + 10);
      if (day < cutoff) old.push(o.key);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  if (old.length) await bucket.delete(old);
  return key;
}
