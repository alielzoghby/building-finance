/**
 * Ordered list of SQL migrations. Each migration is applied once, inside a transaction,
 * and recorded in schema_migrations. Migrations are never edited after they are applied
 * anywhere: add a new file instead.
 */
export interface Migration {
  id: string;
  sql: string;
}

export interface SqlExecutor {
  /** Execute one or more SQL statements without parameters. */
  exec(sql: string): Promise<void>;
  /** Run a query with parameters and return rows. */
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}

export async function applyMigrations(executor: SqlExecutor, migrations: Migration[]): Promise<string[]> {
  await executor.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  const applied = new Set(
    (await executor.query<{ id: string }>('SELECT id FROM schema_migrations')).map((r) => r.id),
  );
  const newlyApplied: string[] = [];
  for (const m of [...migrations].sort((a, b) => a.id.localeCompare(b.id))) {
    if (applied.has(m.id)) continue;
    await executor.exec('BEGIN');
    try {
      await executor.exec(m.sql);
      await executor.query('INSERT INTO schema_migrations (id) VALUES ($1)', [m.id]);
      await executor.exec('COMMIT');
    } catch (err) {
      await executor.exec('ROLLBACK');
      throw new Error(`Migration ${m.id} failed: ${(err as Error).message}`);
    }
    newlyApplied.push(m.id);
  }
  return newlyApplied;
}
