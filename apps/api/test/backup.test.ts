import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RestoreError, restoreBackup, runAutoBackup, type BackupBucket, type BackupFile } from '../src/modules/backup/service';
import { ADMIN, bootstrapBuilding, createTestContext, createUser, login, type TestContext } from './helpers';

let t: TestContext;
let admin: string;
let acc: string;
const P = {} as { A: string; B: string };
let jan: string;
let k = 0;
const key = () => `bk-key-${++k}-${Date.now()}`;

async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}
const call = (ctx: TestContext, method: string, path: string, body?: unknown, token = admin, headers?: Record<string, string>) =>
  ctx.call(method, path, { token, body, headers });
const withKey = (method: string, path: string, body: unknown) => call(t, method, path, body, admin, { 'Idempotency-Key': key() });

async function download(token = admin) {
  const res = await t.app.request('/backup/download', { headers: { Authorization: `Bearer ${token}` } });
  return { res, text: await res.text() };
}

beforeAll(async () => {
  // A realistic building: residents, a closed month with a reserve loan, payments, a reversal, settings.
  t = await createTestContext();
  await bootstrapBuilding(t);
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  acc = (await createUser(t, admin, 'ACCOUNTANT', 'acc@example.com')).token;
  for (const [name, apt] of [['A', '1'], ['B', '2']] as const) {
    P[name] = (await ok(call(t, 'POST', '/persons', { fullName: name }), 201)).id;
    await ok(call(t, 'POST', '/apartments', { apartmentNumber: apt, floorNumber: 1, initialAssignment: { personId: P[name], validFrom: '2026-01-01' } }), 201);
  }
  await ok(call(t, 'PUT', '/treasury/opening/RESERVE', { amount: '1000' }));
  await ok(call(t, 'PUT', `/opening-balances/${P.B}`, { amount: '75.50' }));
  await ok(call(t, 'POST', '/expense-templates', { name: 'نظافة', allocationMethod: 'EQUAL_PER_APARTMENT', defaultAmount: '300', participantPersonIds: [P.A, P.B], validFrom: '2026-01-01' }), 201);
  jan = (await ok(call(t, 'POST', '/months', { year: 2026, month: 1 }), 201)).id;
  const [cleaning] = await ok<any[]>(call(t, 'GET', `/months/${jan}/expenses`));
  await ok(call(t, 'POST', `/expenses/${cleaning.id}/approve`, {}));
  await ok(withKey('POST', `/expenses/${cleaning.id}/payments`, { sources: [{ account: 'RESERVE', amount: '100' }], reserveAsLoan: true, paidDate: '2026-01-03', method: 'CASH' }), 201);
  const pay = await ok(withKey('POST', '/payments', { personId: P.A, amount: '150', receivedDate: '2026-01-10', method: 'CASH', mode: 'AUTO' }), 201);
  await ok(withKey('POST', '/payments', { personId: P.A, amount: '20', receivedDate: '2026-01-11', method: 'CASH', mode: 'AUTO' }), 201);
  await ok(call(t, 'POST', `/payments/${pay.id}/reverse`, { reason: 'اتسجل غلط' }));
  await ok(withKey('POST', '/payments', { personId: P.A, amount: '150', receivedDate: '2026-01-12', method: 'CASH', mode: 'AUTO' }), 201);
  await ok(call(t, 'POST', `/months/${jan}/status`, { status: 'ACTIVE' }));
  await ok(call(t, 'POST', `/months/${jan}/status`, { status: 'READY' }));
  await ok(withKey('POST', `/months/${jan}/close`, { surplusTransfer: '0', deficitCover: '0' }));
  await ok(call(t, 'PUT', '/reports/message-settings', { greeting: 'أهلاً', lines: {} }));
});
afterAll(async () => {
  await t.close();
});

describe('backup & restore', () => {
  it('only an ADMIN can download a backup; it is recorded', async () => {
    expect((await download(acc)).res.status).toBe(403);
    const before = await ok(call(t, 'GET', '/backup'));
    expect(before).toMatchObject({ runs: [], lastBackupAt: null, overdue: true, autoEnabled: false });
    expect((await ok(call(t, 'GET', '/reports/dashboard'))).alerts.backupOverdue).toBe(true);

    const { res, text } = await download();
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toMatch(/attachment; filename="building-finance-backup-\d{4}-\d{2}-\d{2}\.json"/);
    const file = JSON.parse(text) as BackupFile;
    expect(file).toMatchObject({ format: 'bfm-backup', version: 1 });
    expect(file.tables.user_sessions).toEqual([]); // never backed up
    expect(file.tables.treasury_transactions!.length).toBeGreaterThan(5);

    const after = await ok(call(t, 'GET', '/backup'));
    expect(after.runs[0]).toMatchObject({ kind: 'MANUAL', createdByName: ADMIN.fullName });
    expect(after.overdue).toBe(false);
    expect((await ok(call(t, 'GET', '/reports/dashboard'))).alerts.backupOverdue).toBe(false);
  });

  it('restores into an empty database with identical balances, dues and reports', async () => {
    const { text } = await download();
    const file = JSON.parse(text) as BackupFile;
    const t2 = await createTestContext();
    try {
      await restoreBackup(t2.db, file);
      const admin2 = (await login(t2, ADMIN.email, ADMIN.password)).accessToken; // password hashes survive
      for (const path of ['/treasury', '/reports/arrears', `/months/${jan}/closure`, `/persons/${P.B}/statement`, '/reports/annual?year=2026', '/treasury/ledger?limit=500']) {
        const a = await ok(call(t, 'GET', path));
        const b = await ok(call(t2, 'GET', path, undefined, admin2));
        expect(b, path).toEqual(a);
      }
      // Triggers are active again: the ledger is still append-only
      await expect(sql`DELETE FROM treasury_transactions`.execute(t2.db)).rejects.toThrow();
      // The restored system keeps working (receipt numbers continue)
      const p = await ok(call(t2, 'POST', '/payments', { personId: P.B, amount: '10', receivedDate: '2026-02-01', method: 'CASH', mode: 'AUTO' }, admin2, { 'Idempotency-Key': key() }), 201);
      expect(p.receiptNumber).not.toBe('');
    } finally {
      await t2.close();
    }
  });

  it('refuses a non-empty database or a foreign file, and rolls back completely', async () => {
    const { text } = await download();
    const file = JSON.parse(text) as BackupFile;
    await expect(restoreBackup(t.db, file)).rejects.toThrow(RestoreError);
    await expect(restoreBackup(t.db, { ...file, format: 'other' } as unknown as BackupFile)).rejects.toThrow(/Not a building-finance backup/);

    const t3 = await createTestContext();
    try {
      // A tampered file (balances changed) is rejected and nothing is left behind
      const tampered = structuredClone(file);
      tampered.tables.treasury_transactions![0]!.amount = 999999;
      await expect(restoreBackup(t3.db, tampered)).rejects.toThrow(/balances do not match/);
      const n = await sql<{ n: number }>`SELECT count(*)::int AS n FROM buildings`.execute(t3.db);
      expect(n.rows[0]!.n).toBe(0);
    } finally {
      await t3.close();
    }
  });

  it('daily automatic backup writes to the bucket and keeps the last 30 days', async () => {
    const store = new Map<string, string>([
      ['backups/2026-09-01.json', '{}'],
      ['backups/2026-10-10.json', '{}'],
    ]);
    const bucket: BackupBucket = {
      put: async (k, v) => void store.set(k, v),
      list: async () => ({ objects: [...store.keys()].map((key) => ({ key })), truncated: false }),
      delete: async (keys) => {
        for (const k of [keys].flat()) store.delete(k);
      },
    };
    const keyName = await runAutoBackup(t.db, bucket, new Date('2026-11-04T01:00:00Z'));
    expect(keyName).toBe('backups/2026-11-04.json');
    expect([...store.keys()].sort()).toEqual(['backups/2026-10-10.json', 'backups/2026-11-04.json']);
    expect(JSON.parse(store.get(keyName)!).format).toBe('bfm-backup');
    expect((await ok(call(t, 'GET', '/backup'))).runs[0]).toMatchObject({ kind: 'AUTO', createdByName: null });
  });
});
