import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, bootstrapBuilding, createTestContext, createUser, login, type TestContext } from './helpers';

let t: TestContext;
let admin: string;
let viewer: string;
const P: Record<string, string> = {};
let jan: string;
let k = 0;
const key = () => `rep-key-${++k}-${Date.now()}`;

async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}
const call = (method: string, path: string, body?: unknown, token = admin, headers?: Record<string, string>) =>
  t.call(method, path, { token, body, headers });
const withKey = (method: string, path: string, body: unknown) => call(method, path, body, admin, { 'Idempotency-Key': key() });

beforeAll(async () => {
  t = await createTestContext();
  await bootstrapBuilding(t); // start 2026-01
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  viewer = (await createUser(t, admin, 'VIEWER', 'viewer@example.com')).token;
  for (const [name, apt] of [['A', '1'], ['B', '2'], ['C', '3']] as const) {
    P[name] = (await ok(call('POST', '/persons', { fullName: name }), 201)).id;
    await ok(call('POST', '/apartments', { apartmentNumber: apt, floorNumber: 1, initialAssignment: { personId: P[name], validFrom: '2026-01-01' } }), 201);
  }
  await ok(call('PUT', '/treasury/opening/RESERVE', { amount: '1000' }));
  await ok(call('PUT', `/opening-balances/${P.C}`, { amount: '250' }));
  jan = (await ok(call('POST', '/months', { year: 2026, month: 1 }), 201)).id;
  const e = await ok(
    call('POST', '/expenses', { monthId: jan, expenseDate: '2026-01-01', name: 'نظافة', allocationMethod: 'EQUAL_PER_APARTMENT', totalAmount: '900', participantPersonIds: [P.A, P.B, P.C] }),
    201,
  );
  await ok(call('POST', `/expenses/${e.id}/approve`, {}));
  await ok(withKey('POST', '/payments', { personId: P.A, amount: '400', receivedDate: '2026-01-10', method: 'CASH', mode: 'AUTO' }), 201); // 300 + 100 extra
  await ok(withKey('POST', `/expenses/${e.id}/payments`, { sources: [{ account: 'OPERATING', amount: '250' }], paidDate: '2026-01-15', method: 'CASH' }), 201);
});
afterAll(async () => {
  await t.close();
});

describe('reports', () => {
  it('arrears: everyone who still owes, largest first, opening balance included', async () => {
    const r = await ok(call('GET', '/reports/arrears', undefined, viewer));
    expect(r.persons.map((x: any) => [x.personName, x.outstanding])).toEqual([
      ['C', '550.00'], // 250 opening + 300 January
      ['B', '300.00'],
    ]);
    expect(r.total).toBe('850.00');
    expect(r.persons[0].months.map((m: any) => m.isOpening)).toEqual([true, false]);
  });

  it('dashboard: balances, the current month progress, debtors and recent payments', async () => {
    const d = await ok(call('GET', '/reports/dashboard', undefined, viewer));
    expect(d.balances).toEqual({ operating: '50.00', reserve: '1100.00' }); // 300 − 250 ; 1000 + 100 extra
    expect(d.totalOutstanding).toBe('850.00');
    expect(d.topDebtors[0]).toMatchObject({ personName: 'C', outstanding: '550.00', months: 2 });
    expect(d.recentPayments[0]).toMatchObject({ personName: 'A', amount: '400.00', kind: 'COLLECTION' });
    // No month for today's date exists → the latest open month is shown
    expect(d.currentMonth).toMatchObject({ year: 2026, month: 1, totalDue: '900.00', collected: '300.00', remaining: '600.00', budget: '900.00', spent: '250.00' });
    expect(d.alerts).toEqual({ drafts: 0, negativeAccounts: [], monthsReady: 0, backupOverdue: true });
  });

  it('annual: per-month figures and totals for the year', async () => {
    const a = await ok(call('GET', '/reports/annual?year=2026', undefined, viewer));
    expect(a.months).toHaveLength(1);
    expect(a.months[0]).toMatchObject({ month: 1, totalDues: '900.00', collected: '300.00', outstanding: '600.00', spent: '250.00', operatingAtMonthEnd: '50.00', reserveAtMonthEnd: '1100.00' });
    expect(a.totals).toMatchObject({ totalDues: '900.00', collected: '300.00', extraContributions: '100.00' });
    expect((await call('GET', '/reports/annual?year=abc')).status).toBe(400);
  });

  it('treasury: opening + in − out = closing, and the closing equals the live balance', async () => {
    const r = await ok(call('GET', '/reports/treasury?from=2026-01-01&to=2026-12-31', undefined, viewer));
    const reserve = r.accounts.find((a: any) => a.account === 'RESERVE');
    expect(reserve).toMatchObject({ opening: '1000.00', totalIn: '100.00', totalOut: '0.00', closing: '1100.00' });
    const operating = r.accounts.find((a: any) => a.account === 'OPERATING');
    expect(operating.inflows).toEqual([{ type: 'DUES_CURRENT', amount: '300.00' }]);
    expect(operating.outflows).toEqual([{ type: 'EXPENSE_PAYMENT', amount: '250.00' }]);
    const live = await ok(call('GET', '/treasury'));
    for (const acc of r.accounts) {
      expect(acc.closing).toBe(live.accounts.find((x: any) => x.accountType === acc.account).balance);
    }
    expect((await call('GET', '/reports/treasury?from=2026-02-01&to=2026-01-01')).status).toBe(400);
  });
});
