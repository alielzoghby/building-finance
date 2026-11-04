import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, bootstrapBuilding, createTestContext, createUser, login, type TestContext } from './helpers';

let t: TestContext;
let admin: string;
let acc: string;
const P: Record<string, string> = {};
let jan: string;
let feb: string;
let electricity: string;
let k = 0;
const key = () => `close-key-${++k}-${Date.now()}`;

async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}
const call = (method: string, path: string, body?: unknown, token = acc, headers?: Record<string, string>) =>
  t.call(method, path, { token, body, headers });
const withKey = (method: string, path: string, body: unknown, token = acc) => call(method, path, body, token, { 'Idempotency-Key': key() });
async function balances() {
  const tr = await ok(call('GET', '/treasury'));
  return Object.fromEntries(tr.accounts.map((a: any) => [a.accountType, a.balance]));
}
async function toReady(monthId: string) {
  await ok(call('POST', `/months/${monthId}/status`, { status: 'ACTIVE' }));
  await ok(call('POST', `/months/${monthId}/status`, { status: 'READY' }));
}

beforeAll(async () => {
  t = await createTestContext();
  await bootstrapBuilding(t); // start 2026-01 (both January and February have ended)
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  acc = (await createUser(t, admin, 'ACCOUNTANT', 'acc@example.com')).token;
  for (const [name, apt] of [['A', '1'], ['B', '2']] as const) {
    P[name] = (await ok(call('POST', '/persons', { fullName: name }), 201)).id;
    await ok(call('POST', '/apartments', { apartmentNumber: apt, floorNumber: 1, initialAssignment: { personId: P[name], validFrom: '2026-01-01' } }), 201);
  }
  jan = (await ok(call('POST', '/months', { year: 2026, month: 1 }), 201)).id;
  feb = (await ok(call('POST', '/months', { year: 2026, month: 2 }), 201)).id;

  // January: electricity budget 1,000 (500 each). A pays in January (Operating), B pays in February (Reserve).
  const e = await ok(
    call('POST', '/expenses', { monthId: jan, expenseDate: '2026-01-01', name: 'كهرباء', allocationMethod: 'EQUAL_PER_APARTMENT', totalAmount: '1000', participantPersonIds: [P.A, P.B] }),
    201,
  );
  electricity = e.id;
  await ok(call('POST', `/expenses/${electricity}/approve`, {}));
  await ok(withKey('POST', '/payments', { personId: P.A, amount: '500', receivedDate: '2026-01-10', method: 'CASH', mode: 'AUTO' }), 201);
  // Spent only 400 of the 1,000 budget in January → 600 saving
  await ok(withKey('POST', `/expenses/${electricity}/payments`, { sources: [{ account: 'OPERATING', amount: '400' }], paidDate: '2026-01-20', method: 'CASH' }), 201);
  await ok(withKey('POST', '/payments', { personId: P.B, amount: '500', receivedDate: '2026-02-05', method: 'CASH', mode: 'AUTO' }), 201);
});
afterAll(async () => {
  await t.close();
});

describe('pre-closing review', () => {
  it('lists what blocks closing: not READY, drafts, previous month open', async () => {
    const draft = await ok(
      call('POST', '/expenses', { monthId: jan, expenseDate: '2026-01-02', name: 'مسودة', allocationMethod: 'EQUAL_PER_APARTMENT', totalAmount: '10', participantPersonIds: [P.A] }),
      201,
    );
    const p = await ok(call('GET', `/months/${jan}/closing-preview`));
    expect(p.canClose).toBe(false);
    expect(p.blockers).toEqual(expect.arrayContaining(['NOT_READY', 'HAS_DRAFTS']));
    expect((await ok(call('GET', `/months/${feb}/closing-preview`))).blockers).toContain('PREVIOUS_NOT_CLOSED');

    await ok(call('POST', `/expenses/${draft.id}/cancel`, { reason: 'مش محتاجينها' }));
    await toReady(jan);
    expect((await ok(call('GET', `/months/${jan}/closing-preview`))).canClose).toBe(true);
  });

  it('computes the month figures from the ledger as of the month end', async () => {
    const p = await ok(call('GET', `/months/${jan}/closing-preview`));
    expect(p.figures).toMatchObject({
      operatingOpeningBalance: '0.00',
      operatingBalanceAtMonthEnd: '100.00', // 500 collected − 400 spent
      reserveBalanceAtMonthEnd: '0.00', // B paid in February
      totalExpensesApproved: '1000.00',
      totalExpensesSpent: '400.00',
      budgetSavings: '600.00',
      totalDues: '1000.00',
      currentMonthCollections: '500.00',
      arrearsCollections: '0.00',
      transferableSurplus: '100.00',
      deficit: '0.00',
    });
    expect(p.expenses).toEqual([expect.objectContaining({ name: 'كهرباء', budget: '1000.00', spent: '400.00', saving: '600.00', over: '0.00' })]);
  });
});

describe('closing with an explicit decision', () => {
  it('only ADMIN closes; the transfer cannot exceed the surplus; nothing moves automatically', async () => {
    expect((await withKey('POST', `/months/${jan}/close`, { surplusTransfer: '0', deficitCover: '0' })).status).toBe(403);
    const tooMuch = await withKey('POST', `/months/${jan}/close`, { surplusTransfer: '150', deficitCover: '0' }, admin);
    expect(tooMuch.body.code).toBe('CLOSING_AMOUNT_INVALID');
    expect(tooMuch.body.details.max).toBe('100.00');

    const before = await balances();
    const c = await ok(withKey('POST', `/months/${jan}/close`, { surplusTransfer: '60', deficitCover: '0', notes: 'نسيب 40 للتشغيل' }, admin));
    expect(c).toMatchObject({ surplusTransferred: '60.00', surplusDecision: 'PARTIAL', deficitDecision: 'NOT_APPLICABLE', operatingClosingBalance: '40.00' });
    const after = await balances();
    expect(Number(before.OPERATING) - Number(after.OPERATING)).toBe(60);
    expect(Number(after.RESERVE) - Number(before.RESERVE)).toBe(60);
    expect((await ok(call('GET', `/months/${jan}`))).status).toBe('CLOSED');
    expect(c.persons.map((x: any) => [x.personName, x.remainingAmount])).toEqual([['A', '0.00'], ['B', '0.00']]);
  });

  it('a closed month cannot be closed again, changed, or reopened', async () => {
    expect((await withKey('POST', `/months/${jan}/close`, { surplusTransfer: '0', deficitCover: '0' }, admin)).status).toBe(409);
    const adj = await call('POST', '/adjustments', { personId: P.A, monthId: jan, amount: '5', kind: 'OTHER', reason: 'متأخر' });
    expect(adj.body.code).toBe('MONTH_NOT_EDITABLE');
    expect((await call('POST', `/months/${jan}/status`, { status: 'ACTIVE' })).status).toBe(422);
    await expect(sql`UPDATE accounting_months SET status = 'ACTIVE' WHERE id = ${jan}`.execute(t.db)).rejects.toThrow(/cannot be reopened/);
    await expect(sql`UPDATE monthly_closures SET notes = 'x'`.execute(t.db)).rejects.toThrow(/append-only/);
  });

  it('spending on a closed month is still recorded, and its snapshot never changes', async () => {
    await ok(withKey('POST', `/expenses/${electricity}/payments`, { sources: [{ account: 'RESERVE', amount: '100' }], paidDate: '2026-03-01', method: 'CASH' }), 201);
    const c = await ok(call('GET', `/months/${jan}/closure`));
    expect(c.figures.totalExpensesSpent).toBe('400.00');
  });
});

describe('the next month: deficit and late collection', () => {
  it('the surplus moved at January’s close is not counted again in February', async () => {
    const p = await ok(call('GET', `/months/${feb}/closing-preview`));
    expect(p.figures.operatingOpeningBalance).toBe('40.00');
  });

  it('a deficit is shown and covered only as decided; a later collection does not change the snapshot', async () => {
    const febExpense = await ok(
      call('POST', '/expenses', { monthId: feb, expenseDate: '2026-02-01', name: 'صيانة', allocationMethod: 'PER_APARTMENT_RATE', uniformRate: '300', participantPersonIds: [P.A] }),
      201,
    );
    await ok(call('POST', `/expenses/${febExpense.id}/approve`, {}));
    // Operating has 40; spending 200 needs an ADMIN overdraft approval
    await ok(
      withKey(
        'POST',
        `/expenses/${febExpense.id}/payments`,
        { sources: [{ account: 'OPERATING', amount: '200' }], paidDate: '2026-02-10', method: 'CASH', approveOverdraft: true, overdraftReason: 'تصليح عاجل' },
        admin,
      ),
      201,
    );
    await toReady(feb);
    const p = await ok(call('GET', `/months/${feb}/closing-preview`));
    expect(p.figures).toMatchObject({ operatingBalanceAtMonthEnd: '-160.00', deficit: '160.00', transferableSurplus: '0.00', arrearsCollections: '500.00' });

    const c = await ok(withKey('POST', `/months/${feb}/close`, { surplusTransfer: '0', deficitCover: '100' }, admin));
    expect(c).toMatchObject({ deficitCovered: '100.00', deficitDecision: 'PARTIAL', operatingClosingBalance: '-60.00' });
    expect(c.persons).toEqual([expect.objectContaining({ personName: 'A', remainingAmount: '300.00' })]);

    // Closing does not prevent collecting February later
    await ok(withKey('POST', '/payments', { personId: P.A, amount: '300', receivedDate: '2026-03-02', method: 'CASH', mode: 'AUTO' }), 201);
    const s = await ok(call('GET', `/persons/${P.A}/statement`));
    expect(s.months.find((x: any) => x.month === 2).remainingAmount).toBe('0.00');
    const snapshot = await ok(call('GET', `/months/${feb}/closure`));
    expect(snapshot.persons[0].remainingAmount).toBe('300.00');
  });

  it('balances still equal the ledger after closing transfers', async () => {
    const rows = await sql<{ account_type: string; net: string }>`
      SELECT a.account_type, SUM(CASE WHEN t.direction = 'IN' THEN t.amount ELSE -t.amount END)::NUMERIC(12,2) AS net
        FROM treasury_transactions t JOIN financial_accounts a ON a.id = t.account_id GROUP BY a.account_type`.execute(t.db);
    const b = await balances();
    for (const r of rows.rows) expect(b[r.account_type]).toBe(r.net);
  });
});
