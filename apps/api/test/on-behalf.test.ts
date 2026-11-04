import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, bootstrapBuilding, createTestContext, createUser, login, type TestContext } from './helpers';

let t: TestContext;
let admin: string;
let acc: string;
const P: string[] = [];
let jan: string;
let repairs: string; // variable expense 200 shared by 10 → 20 each
let plumbing: string; // variable expense 500 shared by 10 → 50 each
let k = 0;
const key = () => `ob-key-${++k}-${Date.now()}`;

async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}
const call = (method: string, path: string, body?: unknown, token = acc, headers?: Record<string, string>) =>
  t.call(method, path, { token, body, headers });
const withKey = (method: string, path: string, body: unknown, token = acc) => call(method, path, body, token, { 'Idempotency-Key': key() });

async function approvedExpense(monthId: string, name: string, body: Record<string, unknown>) {
  const e = await ok(call('POST', '/expenses', { monthId, expenseDate: '2026-01-05', name, participantPersonIds: P, ...body }), 201);
  await ok(call('POST', `/expenses/${e.id}/approve`, {}));
  return e.id as string;
}
async function balances() {
  const tr = await ok(call('GET', '/treasury'));
  return Object.fromEntries(tr.accounts.map((a: any) => [a.accountType, a.balance]));
}
const statement = (i: number) => ok(call('GET', `/persons/${P[i]}/statement`));

beforeAll(async () => {
  t = await createTestContext();
  await bootstrapBuilding(t); // start 2026-01
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  acc = (await createUser(t, admin, 'ACCOUNTANT', 'acc@example.com')).token;
  await ok(withKey('POST', '/apartments/bulk', { floors: 5, perFloor: 2, startFloor: 1, numbering: 'SEQUENTIAL' }), 201);
  const apts = await ok<any[]>(call('GET', '/apartments'));
  for (let i = 0; i < 10; i++) {
    const id = (await ok(call('POST', '/persons', { fullName: `ساكن ${i + 1}` }), 201)).id;
    P.push(id);
    await ok(call('POST', `/apartments/${apts[i].id}/assignments`, { personId: id, validFrom: '2026-01-01' }), 201);
  }
  jan = (await ok(call('POST', '/months', { year: 2026, month: 1 }), 201)).id;
  await approvedExpense(jan, 'الاشتراك الشهري', { allocationMethod: 'PER_APARTMENT_RATE', uniformRate: '400' });
  repairs = await approvedExpense(jan, 'إصلاح', { allocationMethod: 'EQUAL_PER_APARTMENT', totalAmount: '200' });
});
afterAll(async () => {
  await t.close();
});

describe('a resident pays an expense out of pocket', () => {
  it("the user's example: owes 400 + 20 = 420, pays the 200 repair himself → remaining 220; the treasury does not move", async () => {
    expect((await statement(0)).summary.outstanding).toBe('420.00');
    const before = await balances();

    const body = { personId: P[0], amount: '200', paidDate: '2026-01-15' };
    const dry = await ok(call('POST', `/expenses/${repairs}/on-behalf?dryRun=1`, body));
    expect(dry).toMatchObject({ dryRun: true, creditAmount: '0.00' });
    expect(dry.allocations.map((a: any) => [a.month, a.amount])).toEqual([[1, '200.00']]);
    expect((await statement(0)).summary.outstanding).toBe('420.00'); // dry-run saved nothing

    const r = await ok(withKey('POST', `/expenses/${repairs}/on-behalf`, body), 201);
    expect(r.receiptNumber).toMatch(/^RCP-2026-\d{6}$/);
    const s = await statement(0);
    expect(s.summary.outstanding).toBe('220.00');
    expect(s.payments[0]).toMatchObject({ kind: 'ON_BEHALF', totalAmount: '200.00', creditAmount: '0.00' });

    expect(await balances()).toEqual(before);
    const ep = await ok(call('GET', `/expenses/${repairs}/payments`));
    expect([ep.paidAmount, ep.paymentStatus]).toEqual(['200.00', 'PAID']);
    expect(ep.payments[0]).toMatchObject({ funding: 'RESIDENT', paidByName: 'ساكن 1', residentCreditAmount: '0.00', sources: [{ account: 'OPERATING', amount: '200.00' }] });
  });

  it('what exceeds the resident’s dues becomes money owed to them (not an extra contribution)', async () => {
    plumbing = await approvedExpense(jan, 'سباكة', { allocationMethod: 'EQUAL_PER_APARTMENT', totalAmount: '500' });
    // Resident 2 owes 400 + 20 + 50 = 470 and pays the 500 plumbing → 30 owed to them
    const r = await ok(withKey('POST', `/expenses/${plumbing}/on-behalf`, { personId: P[1], amount: '500', paidDate: '2026-01-20' }), 201);
    expect(r.creditAmount).toBe('30.00');
    const s = await statement(1);
    expect([s.summary.outstanding, s.summary.residentCredit, s.summary.extraContributions]).toEqual(['0.00', '30.00', '0.00']);
    const credit = await ok(call('GET', `/persons/${P[1]}/credit`));
    expect(credit.entries.map((e: any) => [e.direction, e.kind, e.amount])).toEqual([['IN', 'ON_BEHALF_EXCESS', '30.00']]);
  });

  it('spending above the budget through a resident also needs confirmation', async () => {
    const res = await withKey('POST', `/expenses/${plumbing}/on-behalf`, { personId: P[2], amount: '10', paidDate: '2026-01-20' });
    expect(res.body.code).toBe('OVER_BUDGET_NOT_CONFIRMED');
  });
});

describe('resident credit', () => {
  it('can be applied to the resident’s next dues (no treasury movement)', async () => {
    const feb = (await ok(call('POST', '/months', { year: 2026, month: 2 }), 201)).id;
    const e = await ok(
      call('POST', '/expenses', { monthId: feb, expenseDate: '2026-02-01', name: 'فبراير', allocationMethod: 'PER_APARTMENT_RATE', uniformRate: '100', participantPersonIds: [P[1]] }),
      201,
    );
    await ok(call('POST', `/expenses/${e.id}/approve`, {}));
    const before = await balances();
    const credit = await ok(withKey('POST', `/persons/${P[1]}/credit/apply`, {}), 201);
    expect(credit.balance).toBe('0.00');
    const s = await statement(1);
    expect(s.summary.outstanding).toBe('70.00'); // 100 − 30
    expect(s.payments[0]).toMatchObject({ kind: 'CREDIT_APPLICATION', totalAmount: '30.00' });
    expect(await balances()).toEqual(before);

    const again = await withKey('POST', `/persons/${P[1]}/credit/apply`, {});
    expect(again.body.code).toBe('NOTHING_TO_APPLY');
  });

  it('can be refunded in cash by an ADMIN (treasury OUT)', async () => {
    // Resident 6 owes 400 + 20 + 50 = 470 and pays a 600 expense charged to resident 7 → 130 owed to them
    const stairs = await ok(
      call('POST', '/expenses', { monthId: jan, expenseDate: '2026-01-05', name: 'كهرباء السلم', allocationMethod: 'EQUAL_PER_APARTMENT', totalAmount: '600', participantPersonIds: [P[6]] }),
      201,
    );
    await ok(call('POST', `/expenses/${stairs.id}/approve`, {}));
    expect((await statement(5)).summary.outstanding).toBe('470.00');
    const r = await ok(withKey('POST', `/expenses/${stairs.id}/on-behalf`, { personId: P[5], amount: '600', paidDate: '2026-01-25' }), 201);
    expect(r.creditAmount).toBe('130.00');

    expect((await withKey('POST', `/persons/${P[5]}/credit/refund`, { amount: '100', account: 'RESERVE', date: '2026-01-26' })).status).toBe(403);
    await ok(withKey('POST', '/treasury/operations', { kind: 'DEPOSIT', account: 'RESERVE', amount: '1000', date: '2026-01-26', description: 'إيداع' }, admin), 201);
    const before = await balances();
    const c = await ok(withKey('POST', `/persons/${P[5]}/credit/refund`, { amount: '100', account: 'RESERVE', date: '2026-01-26' }, admin), 201);
    expect(c.balance).toBe('30.00');
    const after = await balances();
    expect(Number(before.RESERVE) - Number(after.RESERVE)).toBe(100);
    const tooMuch = await withKey('POST', `/persons/${P[5]}/credit/refund`, { amount: '30.01', account: 'RESERVE', date: '2026-01-26' }, admin);
    expect(tooMuch.body.code).toBe('CREDIT_INSUFFICIENT');
  });
});

describe('reversing a resident-paid expense', () => {
  it('must go through the resident receipt, which undoes both sides', async () => {
    const ep = await ok(call('GET', `/expenses/${repairs}/payments`));
    const direct = await call('POST', `/expense-payments/${ep.payments[0].id}/reverse`, { reason: 'تجربة' }, admin);
    expect(direct.body.code).toBe('USE_PAYMENT_REVERSAL');

    const before = await balances();
    await ok(call('POST', `/payments/${ep.payments[0].residentPaymentId}/reverse`, { reason: 'اتسجل غلط' }, admin));
    expect((await statement(0)).summary.outstanding).toBe('470.00'); // 400 + 20 + 50 (plumbing) again
    const after = await ok(call('GET', `/expenses/${repairs}/payments`));
    expect([after.paidAmount, after.paymentStatus]).toEqual(['0.00', 'UNPAID']);
    expect(await balances()).toEqual(before);
  });

  it('cannot be reversed once the resident credit it created was used', async () => {
    const ep = await ok(call('GET', `/expenses/${plumbing}/payments`));
    const res = await call('POST', `/payments/${ep.payments[0].residentPaymentId}/reverse`, { reason: 'تجربة' }, admin);
    expect(res.body.code).toBe('CREDIT_ALREADY_USED');
  });
});
