import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayInTimeZone } from '@bfm/domain';
import { applyMigrations } from '../src/db/migrations';
import { loadMigrations } from '../src/db/load-migrations';
import { ADMIN, BOOTSTRAP_TOKEN, bootstrapBuilding, createTestContext, createUser, login, type TestContext } from './helpers';

let t: TestContext;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(async () => {
  await t.close();
});

describe('migrations', () => {
  it('are idempotent', async () => {
    const applied = await applyMigrations(
      {
        exec: async (sql) => {
          await t.pg.exec(sql);
        },
        query: async <T>(sql: string, params?: unknown[]) => (await t.pg.query<T>(sql, params)).rows,
      },
      loadMigrations(),
    );
    expect(applied).toEqual([]);
  });
});

describe('bootstrap', () => {
  it('requires the bootstrap token', async () => {
    const res = await t.call('POST', '/setup/bootstrap', { headers: { 'X-Bootstrap-Token': 'wrong-token-wrong-token' }, body: {} });
    expect(res.status).toBe(403);
  });

  it('rejects a system start date that is not the first of a month', async () => {
    const res = await t.call('POST', '/setup/bootstrap', {
      headers: { 'X-Bootstrap-Token': BOOTSTRAP_TOKEN },
      body: { building: { name: 'X', systemStartDate: '2026-01-15' }, admin: ADMIN },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('creates the building once only', async () => {
    await bootstrapBuilding(t);
    const again = await t.call('POST', '/setup/bootstrap', {
      headers: { 'X-Bootstrap-Token': BOOTSTRAP_TOKEN },
      body: { building: { name: 'Y', systemStartDate: '2026-01-01' }, admin: { ...ADMIN, email: 'other@example.com' } },
    });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ALREADY_BOOTSTRAPPED');
  });
});

describe('bootstrap default start month', () => {
  it('starts at the current month (Cairo) when no system start date is given', async () => {
    const t2 = await createTestContext();
    try {
      const res = await t2.call('POST', '/setup/bootstrap', {
        headers: { 'X-Bootstrap-Token': BOOTSTRAP_TOKEN },
        body: { building: { name: 'بدون تاريخ' }, admin: ADMIN },
      });
      expect(res.status).toBe(201);
      const tokens = await login(t2, ADMIN.email, ADMIN.password);
      const next = await t2.call('GET', '/months/next', { token: tokens.accessToken });
      const today = todayInTimeZone('Africa/Cairo');
      expect(next.body).toMatchObject({ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) });
    } finally {
      await t2.close();
    }
  });
});

describe('login and sessions', () => {
  it('rejects wrong credentials with the same error for unknown emails', async () => {
    const wrong = await t.call('POST', '/auth/login', { body: { email: ADMIN.email, password: 'nope-nope' } });
    const unknown = await t.call('POST', '/auth/login', { body: { email: 'ghost@example.com', password: 'nope-nope' } });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
    expect(unknown.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('logs in case-insensitively and returns the current user', async () => {
    const tokens = await login(t, ADMIN.email.toUpperCase(), ADMIN.password);
    const me = await t.call('GET', '/auth/me', { token: tokens.accessToken });
    expect(me.status).toBe(200);
    expect(me.body.role).toBe('ADMIN');
    expect(me.body.email).toBe(ADMIN.email);
  });

  it('requires a valid bearer token', async () => {
    expect((await t.call('GET', '/auth/me')).status).toBe(401);
    expect((await t.call('GET', '/auth/me', { token: 'garbage' })).status).toBe(401);
  });

  it('rotates refresh tokens and revokes all sessions when a used token is replayed', async () => {
    const first = await login(t, ADMIN.email, ADMIN.password);
    const rotated = await t.call('POST', '/auth/refresh', { body: { refreshToken: first.refreshToken } });
    expect(rotated.status).toBe(200);
    expect(rotated.body.refreshToken).not.toBe(first.refreshToken);

    // Replay of the old token = theft signal
    const replay = await t.call('POST', '/auth/refresh', { body: { refreshToken: first.refreshToken } });
    expect(replay.status).toBe(401);
    // The legitimately rotated token is revoked too
    const after = await t.call('POST', '/auth/refresh', { body: { refreshToken: rotated.body.refreshToken } });
    expect(after.status).toBe(401);
  });

  it('logout revokes the refresh token', async () => {
    const s = await login(t, ADMIN.email, ADMIN.password);
    expect((await t.call('POST', '/auth/logout', { body: { refreshToken: s.refreshToken } })).status).toBe(204);
    expect((await t.call('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } })).status).toBe(401);
  });
});

describe('users and roles', () => {
  it('lets only ADMIN manage users', async () => {
    const admin = await login(t, ADMIN.email, ADMIN.password);
    const accountant = await createUser(t, admin.accessToken, 'ACCOUNTANT', 'acc@example.com');
    expect((await t.call('GET', '/users', { token: accountant.token })).status).toBe(403);
    const list = await t.call('GET', '/users', { token: admin.accessToken });
    expect(list.status).toBe(200);
    expect(list.body.map((u: { email: string }) => u.email)).toContain('acc@example.com');
  });

  it('rejects duplicate emails', async () => {
    const admin = await login(t, ADMIN.email, ADMIN.password);
    const res = await t.call('POST', '/users', {
      token: admin.accessToken,
      body: { fullName: 'Dup', email: 'ACC@example.com', password: 'password-123', role: 'VIEWER' },
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('EMAIL_TAKEN');
  });

  it('prevents an admin from demoting or deactivating themselves', async () => {
    const admin = await login(t, ADMIN.email, ADMIN.password);
    const res = await t.call('PATCH', `/users/${admin.user.id}`, { token: admin.accessToken, body: { isActive: false } });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('CANNOT_MODIFY_SELF');
  });

  it('blocks a deactivated user immediately, even with a valid access token', async () => {
    const admin = await login(t, ADMIN.email, ADMIN.password);
    const viewer = await createUser(t, admin.accessToken, 'VIEWER', 'viewer@example.com');
    expect((await t.call('GET', '/auth/me', { token: viewer.token })).status).toBe(200);

    const off = await t.call('PATCH', `/users/${viewer.id}`, { token: admin.accessToken, body: { isActive: false } });
    expect(off.status).toBe(200);

    const me = await t.call('GET', '/auth/me', { token: viewer.token });
    expect(me.status).toBe(401);
    expect(me.body.code).toBe('USER_INACTIVE');
    const relogin = await t.call('POST', '/auth/login', { body: { email: 'viewer@example.com', password: viewer.password } });
    expect(relogin.body.code).toBe('USER_INACTIVE');
  });

  it('applies role changes immediately', async () => {
    const admin = await login(t, ADMIN.email, ADMIN.password);
    const u = await createUser(t, admin.accessToken, 'ACCOUNTANT', 'promote@example.com');
    const person = { fullName: 'Someone' };
    expect((await t.call('POST', '/persons', { token: u.token, body: person })).status).toBe(201);
    await t.call('PATCH', `/users/${u.id}`, { token: admin.accessToken, body: { role: 'VIEWER' } });
    expect((await t.call('POST', '/persons', { token: u.token, body: person })).status).toBe(403);
  });
});
