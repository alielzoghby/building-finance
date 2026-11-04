import { createApp } from './app';
import { createPgDatabase, type Database } from './db/client';
import { runAutoBackup, type BackupBucket } from './modules/backup/service';
import { loadConfig, type AppConfig, type RawEnv } from './platform/config';

export interface Env extends RawEnv {
  HYPERDRIVE: Hyperdrive;
  /** R2 bucket for the daily backup (optional; without it only manual downloads exist). */
  BACKUPS?: R2Bucket;
}

let cachedConfig: AppConfig | null = null;
// One DB instance per request; destroyed after the response (Hyperdrive does the pooling).
const requestDbs = new WeakMap<Request, Database>();

const app = createApp({
  resolve: (c) => {
    const env = c.env as unknown as Env;
    cachedConfig ??= loadConfig(env);
    let db = requestDbs.get(c.req.raw);
    if (!db) {
      db = createPgDatabase(env.HYPERDRIVE.connectionString);
      requestDbs.set(c.req.raw, db);
    }
    return { db, config: cachedConfig };
  },
  logError: (err, c) => {
    // Structured log line; visible with `wrangler tail` and in the Cloudflare dashboard.
    console.error(
      JSON.stringify({
        level: 'error',
        method: c.req.method,
        path: c.req.path,
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      }),
    );
  },
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return await app.fetch(request, env, ctx);
    } finally {
      const db = requestDbs.get(request);
      if (db) ctx.waitUntil(db.destroy());
    }
  },
  /** Cron Trigger (wrangler.jsonc "triggers"): the daily automatic backup to R2. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (!env.BACKUPS) return;
    const db = createPgDatabase(env.HYPERDRIVE.connectionString);
    ctx.waitUntil(
      runAutoBackup(db, env.BACKUPS as unknown as BackupBucket)
        .then((key) => console.log(JSON.stringify({ level: 'info', message: 'backup done', key })))
        .catch((err) => console.error(JSON.stringify({ level: 'error', message: 'backup failed', error: String(err) })))
        .finally(() => db.destroy()),
    );
  },
} satisfies ExportedHandler<Env>;
