import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signAccessToken } from '../src/platform/auth';
import { ADMIN, bootstrapBuilding, createTestContext, createUser, login, testConfig, type TestContext } from './helpers';

const WEB = 'https://building-finance.pages.dev';
let t: TestContext;
let admin: string;
let acc: { token: string; id: string; email: string };

beforeAll(async () => {
  t = await createTestContext({ allowedOrigins: [WEB] });
  await bootstrapBuilding(t);
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  const u = await createUser(t, admin, 'ACCOUNTANT', 'acc@example.com');
  acc = { token: u.token, id: u.id, email: 'acc@example.com' };
});
afterAll(async () => {
  await t.close();
});

const tryLogin = (password: string, email = acc.email) => t.call('POST', '/auth/login', { body: { email, password } });

describe('login lockout (5 wrong passwords → 15 minutes)', () => {
  it('locks on the 5th wrong password, even for the right password afterwards', async () => {
    for (let i = 0; i < 4; i++) expect((await tryLogin('wrong-password')).status).toBe(401);
    const fifth = await tryLogin('wrong-password');
    expect(fifth.status).toBe(429);
    expect(fifth.body.code).toBe('ACCOUNT_LOCKED');
    expect(fifth.body.details.retryAfterSeconds).toBeGreaterThan(14 * 60);
    expect((await tryLogin('accountant-password-1')).body.code).toBe('ACCOUNT_LOCKED');
  });

  it('unlocks after the lock period, and a successful login resets the counter', async () => {
    await sql`UPDATE app_users SET locked_until = now() - interval '1 second' WHERE id = ${acc.id}`.execute(t.db);
    expect((await tryLogin('accountant-password-1')).status).toBe(200);
    // Counter was reset: 4 more wrong attempts do not lock
    for (let i = 0; i < 4; i++) expect((await tryLogin('wrong-password')).status).toBe(401);
    expect((await tryLogin('accountant-password-1')).status).toBe(200);
  });

  it('an ADMIN password reset unlocks the account', async () => {
    for (let i = 0; i < 5; i++) await tryLogin('wrong-password');
    expect((await tryLogin('accountant-password-1')).status).toBe(429);
    const r = await t.call('PATCH', `/users/${acc.id}`, { token: admin, body: { password: 'reset-password-9' } });
    expect(r.status).toBe(200);
    expect((await tryLogin('reset-password-9')).status).toBe(200);
  });

  it('unknown emails are answered like wrong passwords', async () => {
    const r = await tryLogin('whatever-123', 'nobody@example.com');
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('INVALID_CREDENTIALS');
  });
});

describe('change password', () => {
  it('needs the current password', async () => {
    const s = await login(t, acc.email, 'reset-password-9');
    const r = await t.call('POST', '/auth/change-password', { token: s.accessToken, body: { currentPassword: 'nope-nope', newPassword: 'brand-new-pass-1' } });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('WRONG_PASSWORD');
    const same = await t.call('POST', '/auth/change-password', { token: s.accessToken, body: { currentPassword: 'reset-password-9', newPassword: 'reset-password-9' } });
    expect(same.status).toBe(400);
  });

  it('signs out every device and rejects older access tokens', async () => {
    const other = await login(t, acc.email, 'reset-password-9'); // another device
    const s = await login(t, acc.email, 'reset-password-9');
    const r = await t.call('POST', '/auth/change-password', { token: s.accessToken, body: { currentPassword: 'reset-password-9', newPassword: 'brand-new-pass-1' } });
    expect(r.status).toBe(200);
    // The new tokens work
    expect((await t.call('GET', '/auth/me', { token: r.body.accessToken })).status).toBe(200);
    // The other device's refresh token is revoked
    expect((await t.call('POST', '/auth/refresh', { body: { refreshToken: other.refreshToken } })).status).toBe(401);
    // An access token issued before the change is rejected
    const old = await signAccessToken({ id: acc.id, buildingId: r.body.user.buildingId }, testConfig.jwtSecret, 900, Date.now() - 60_000);
    expect((await t.call('GET', '/auth/me', { token: old.token })).status).toBe(401);
    // Old password no longer works, the new one does
    expect((await tryLogin('reset-password-9')).status).toBe(401);
    expect((await tryLogin('brand-new-pass-1')).status).toBe(200);
  });
});

describe('HTTP hardening', () => {
  it('CORS allows only the configured web origin', async () => {
    const good = await t.app.request('/health', { headers: { Origin: WEB } });
    expect(good.headers.get('Access-Control-Allow-Origin')).toBe(WEB);
    const bad = await t.app.request('/health', { headers: { Origin: 'https://evil.example' } });
    expect(bad.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('sends security headers', async () => {
    const r = await t.app.request('/health');
    expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(r.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
  });

  it('rejects oversized bodies', async () => {
    const r = await t.app.request('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.c', password: 'x'.repeat(300 * 1024) }),
    });
    expect(r.status).toBe(413);
  });
});
