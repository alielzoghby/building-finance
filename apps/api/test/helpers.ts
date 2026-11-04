import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { createApp, type App } from '../src/app';
import { PG_TYPE_PARSERS, type Database } from '../src/db/client';
import { applyMigrations } from '../src/db/migrations';
import { loadMigrations } from '../src/db/load-migrations';
import { createPgliteDatabase } from '../src/db/pglite-dialect';
import type { AppConfig } from '../src/platform/config';

export const BOOTSTRAP_TOKEN = 'test-bootstrap-token-123456';

export const testConfig: AppConfig = {
  jwtSecret: 'test-secret-test-secret-test-secret-123',
  bootstrapToken: BOOTSTRAP_TOKEN,
  accessTokenTtlSeconds: 900,
  refreshTokenTtlSeconds: 3600,
  pbkdf2Iterations: 1_000, // fast tests; production uses 100,000
  loginMaxAttempts: 5,
  loginLockMinutes: 15,
  allowedOrigins: [],
  autoBackupEnabled: false,
};

export interface TestContext {
  pg: PGlite;
  db: Database;
  app: App;
  call: (method: string, path: string, opts?: CallOptions) => Promise<{ status: number; body: any }>;
  close: () => Promise<void>;
}

export interface CallOptions {
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export async function createTestContext(configOverrides: Partial<AppConfig> = {}): Promise<TestContext> {
  const pg = new PGlite({
    extensions: { btree_gist },
    // Same as production: DATE columns as "YYYY-MM-DD" strings
    parsers: PG_TYPE_PARSERS,
  });
  await pg.waitReady;
  await applyMigrations(
    {
      exec: async (sql) => {
        await pg.exec(sql);
      },
      query: async <T>(sql: string, params?: unknown[]) => (await pg.query<T>(sql, params)).rows,
    },
    loadMigrations(),
  );
  const db = createPgliteDatabase(pg);
  const app = createApp({
    resolve: () => ({ db, config: { ...testConfig, ...configOverrides } }),
    logError: (err) => console.error(err),
  });

  const call: TestContext['call'] = async (method, path, opts = {}) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await app.request(path, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  return {
    pg,
    db,
    app,
    call,
    close: async () => {
      await pg.close();
    },
  };
}

export const ADMIN = { fullName: 'مدير العمارة', email: 'admin@example.com', password: 'admin-password-1' };

export async function bootstrapBuilding(t: TestContext) {
  const res = await t.call('POST', '/setup/bootstrap', {
    headers: { 'X-Bootstrap-Token': BOOTSTRAP_TOKEN },
    body: {
      building: { name: 'عمارة النخيل', address: 'القاهرة', floorsCount: 5, systemStartDate: '2026-01-01' },
      admin: ADMIN,
    },
  });
  if (res.status !== 201) throw new Error(`bootstrap failed: ${JSON.stringify(res.body)}`);
  return res.body as { buildingId: string; adminId: string };
}

export async function login(t: TestContext, email: string, password: string) {
  const res = await t.call('POST', '/auth/login', { body: { email, password } });
  if (res.status !== 200) throw new Error(`login failed: ${JSON.stringify(res.body)}`);
  return res.body as { accessToken: string; refreshToken: string; user: { id: string } };
}

export async function createUser(
  t: TestContext,
  adminToken: string,
  role: 'ADMIN' | 'ACCOUNTANT' | 'VIEWER',
  email: string,
) {
  const password = `${role.toLowerCase()}-password-1`;
  const res = await t.call('POST', '/users', {
    token: adminToken,
    body: { fullName: `User ${role}`, email, password, role },
  });
  if (res.status !== 201) throw new Error(`create user failed: ${JSON.stringify(res.body)}`);
  const tokens = await login(t, email, password);
  return { id: res.body.id as string, token: tokens.accessToken, password };
}
