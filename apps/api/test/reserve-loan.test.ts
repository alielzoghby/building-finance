import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, bootstrapBuilding, createTestContext, login, type TestContext } from './helpers';

/**
 * Reserve loans (approved 2026-11-04): spending financed from the Reserve while Operating is empty is a loan
 * to the month — repaid first at closing; whatever can't be repaid stays covered by the Reserve.
 * Late dues are deposited to the Reserve as "إيداع متأخرات شهر X".
 */
let t: TestContext;
let admin: string;
const P = {} as { A: string; B: string };
let jan: string;
let electricity: string;
let cleaning: string;
let k = 0;
const key = () => `loan-key-${++k}-${Date.now()}`;

async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}
const call = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => t.call(method, path, { token: admin, body, headers });
const withKey = (method: string, path: string, body: unknown) => call(method, path, body, { 'Idempotency-Key': key() });
async function balances() {
  const tr = await ok(call('GET', '/treasury'));
  return Object.fromEntries(tr.accounts.map((a: any) => [a.accountType, a.balance]));
}
const expense = async (name: string, totalAmount: string) => {
  const e = await ok(
    call('POST', '/expenses', { monthId: jan, expenseDate: '2026-01-01', name, allocationMethod: 'EQUAL_PER_APARTMENT', totalAmount, participantPersonIds: [P.A, P.B] }),
    201,
  );
  await ok(call('POST', `/expenses/${e.id}/approve`, {}));
  return e.id as string;
};

beforeAll(async () => {
  t = await createTestContext();
  await bootstrapBuilding(t);
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  for (const [name, apt] of [['A', '1'], ['B', '2']] as const) {
    P[name] = (await ok(call('POST', '/persons', { fullName: name }), 201)).id;
    await ok(call('POST', '/apartments', { apartmentNumber: apt, floorNumber: 1, initialAssignment: { personId: P[name], validFrom: '2026-01-01' } }), 201);
  }
  await ok(call('PUT', '/treasury/opening/RESERVE', { amount: '1000' }));
  jan = (await ok(call('POST', '/months', { year: 2026, month: 1 }), 201)).id;
  electricity = await expense('شحن كهرباء', '400'); // 200 each
  cleaning = await expense('نظافة', '600'); // 300 each → 500 per person, 1,000 total
});
afterAll(async () => {
  await t.close();
});

describe('reserve loans', () => {
  it('a loan moves Reserve → Operating for the month and pays the expense from Operating', async () => {
    await ok(
      withKey('POST', `/expenses/${electricity}/payments`, {
        sources: [{ account: 'RESERVE', amount: '200' }],
        reserveAsLoan: true,
        paidDate: '2026-01-05',
        method: 'CASH',
      }),
      201,
    );
    expect(await balances()).toEqual({ OPERATING: '0.00', RESERVE: '800.00' });
    const ep = await ok(call('GET', `/expenses/${electricity}/payments`));
    expect(ep.payments[0].sources).toEqual([{ account: 'RESERVE', amount: '200.00', loan: true }]);
    const ledger = await ok<any[]>(call('GET', '/treasury/ledger'));
    expect(ledger.filter((l) => l.type === 'RESERVE_LOAN').map((l) => [l.account, l.direction])).toEqual(
      expect.arrayContaining([
        ['RESERVE', 'OUT'],
        ['OPERATING', 'IN'],
      ]),
    );
    expect(ledger.find((l) => l.type === 'RESERVE_LOAN').description).toContain('سلفة من الحصالة لشهر 1/2026');
  });

  it('a mixed payment keeps the Operating part and the loan part apart; reversing it cancels the loan', async () => {
    await ok(withKey('POST', '/payments', { personId: P.A, amount: '100', receivedDate: '2026-01-06', method: 'CASH', mode: 'AUTO' }), 201);
    await ok(
      withKey('POST', `/expenses/${electricity}/payments`, {
        sources: [
          { account: 'OPERATING', amount: '30' },
          { account: 'RESERVE', amount: '50' },
        ],
        reserveAsLoan: true,
        paidDate: '2026-01-06',
        method: 'CASH',
      }),
      201,
    );
    const ep = await ok(call('GET', `/expenses/${electricity}/payments`));
    expect(ep.payments[1].sources).toEqual([
      { account: 'OPERATING', amount: '30.00' },
      { account: 'RESERVE', amount: '50.00', loan: true },
    ]);
    expect(await balances()).toEqual({ OPERATING: '70.00', RESERVE: '750.00' });
    expect((await ok(call('GET', `/months/${jan}/closing-preview`))).figures.reserveLoans).toBe('250.00');

    await ok(call('POST', `/expense-payments/${ep.payments[1].id}/reverse`, { reason: 'اتسجلت غلط' }), 204);
    expect(await balances()).toEqual({ OPERATING: '100.00', RESERVE: '800.00' });
    expect((await ok(call('GET', `/months/${jan}/closing-preview`))).figures.reserveLoans).toBe('200.00');
  });

  it('closing repays the loan first and the unrecovered part stays covered by the Reserve', async () => {
    await ok(withKey('POST', '/payments', { personId: P.A, amount: '400', receivedDate: '2026-01-10', method: 'CASH', mode: 'AUTO' }), 201);
    // A paid 500 in January; spending: 30 (Operating part of the reversed payment) + 400 cleaning. B paid nothing.
    // Reversals are dated today, so the reversed 30 came back to Operating AFTER January:
    // Operating at Jan 31 = 100 + 50 − 80 + 400 − 400 = 70 (now 100).
    await ok(withKey('POST', `/expenses/${cleaning}/payments`, { sources: [{ account: 'OPERATING', amount: '400' }], paidDate: '2026-01-20', method: 'CASH' }), 201);
    await ok(call('POST', `/months/${jan}/status`, { status: 'ACTIVE' }));
    await ok(call('POST', `/months/${jan}/status`, { status: 'READY' }));

    const p = await ok(call('GET', `/months/${jan}/closing-preview`));
    expect(p.figures).toMatchObject({
      currentMonthCollections: '500.00',
      reserveLoans: '200.00',
      operatingBalanceAtMonthEnd: '70.00',
      reserveLoanRepayment: '70.00',
      reserveLoanCovered: '130.00',
      transferableSurplus: '0.00',
      deficit: '0.00',
    });
    const tooMuch = await withKey('POST', `/months/${jan}/close`, { surplusTransfer: '1', deficitCover: '0' });
    expect(tooMuch.status).toBe(422);

    const c = await ok(withKey('POST', `/months/${jan}/close`, { surplusTransfer: '0', deficitCover: '0' }));
    expect(c.figures).toMatchObject({ reserveLoans: '200.00', reserveLoanRepayment: '70.00', reserveLoanCovered: '130.00', operatingBalanceAtMonthEnd: '70.00' });
    expect(await balances()).toEqual({ OPERATING: '30.00', RESERVE: '870.00' });
    const repay = (await ok<any[]>(call('GET', '/treasury/ledger'))).find((l) => l.type === 'RESERVE_LOAN_REPAYMENT' && l.account === 'RESERVE');
    expect(repay).toMatchObject({ direction: 'IN', amount: '70.00', description: 'استرداد سحب من الحصالة 2026-01' });
    expect(repay.occurredAt.slice(0, 10)).toBe('2026-01-31');
  });

  it('late dues go to the Reserve as "إيداع متأخرات شهر X"', async () => {
    await ok(withKey('POST', '/payments', { personId: P.B, amount: '500', receivedDate: '2026-02-05', method: 'CASH', mode: 'AUTO' }), 201);
    const dep = (await ok<any[]>(call('GET', '/treasury/ledger?account=RESERVE'))).find((l) => l.type === 'DUES_ARREARS');
    expect(dep).toMatchObject({ type: 'DUES_ARREARS', amount: '500.00' });
    expect(dep.description).toMatch(/^إيداع متأخرات شهر 1\/2026 — B — /);
    expect(await balances()).toEqual({ OPERATING: '30.00', RESERVE: '1370.00' });
  });

  it('a closed month cannot borrow', async () => {
    const r = await withKey('POST', `/expenses/${electricity}/payments`, {
      sources: [{ account: 'RESERVE', amount: '10' }],
      reserveAsLoan: true,
      paidDate: '2026-02-06',
      method: 'CASH',
    });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('MONTH_NOT_EDITABLE');
  });
});
