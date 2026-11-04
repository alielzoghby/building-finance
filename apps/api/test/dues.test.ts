import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, bootstrapBuilding, createTestContext, createUser, login, type TestContext } from './helpers';

let t: TestContext;
let admin: string;
let acc: string;
const P: Record<string, string> = {};
let jan: string;
let expenseId: string;

async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}
const call = (method: string, path: string, body?: unknown, token = acc) => t.call(method, path, { token, body });
const duesOf = async (monthId: string) =>
  Object.fromEntries((await ok(call('GET', `/months/${monthId}/dues`))).persons.map((p: any) => [p.personName, p.totalDue]));

beforeAll(async () => {
  t = await createTestContext();
  await bootstrapBuilding(t); // system start 2026-01 → opening period 2025-12
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  acc = (await createUser(t, admin, 'ACCOUNTANT', 'acc@example.com')).token;
  for (const name of ['A', 'B', 'C']) P[name] = (await ok(call('POST', '/persons', { fullName: name }), 201)).id;
  const owners: [string, string][] = [['1', 'A'], ['2', 'A'], ['3', 'B']];
  for (const [n, owner] of owners) {
    await ok(call('POST', '/apartments', { apartmentNumber: n, floorNumber: 1, initialAssignment: { personId: P[owner], validFrom: '2026-01-01' } }), 201);
  }
  jan = (await ok(call('POST', '/months', { year: 2026, month: 1 }), 201)).id;
  const e = await ok(
    call('POST', '/expenses', {
      monthId: jan, expenseDate: '2026-01-05', name: 'كهرباء', allocationMethod: 'EQUAL_PER_APARTMENT', totalAmount: '300', participantPersonIds: [P.A, P.B],
    }),
    201,
  );
  expenseId = e.id;
  await ok(call('POST', `/expenses/${e.id}/approve`, {}));
  // A DRAFT expense must not count
  await ok(
    call('POST', '/expenses', {
      monthId: jan, expenseDate: '2026-01-06', name: 'مسودة', allocationMethod: 'EQUAL_PER_APARTMENT', totalAmount: '999', participantPersonIds: [P.A, P.B],
    }),
    201,
  );
});
afterAll(async () => {
  await t.close();
});

describe('monthly dues (BRD §5)', () => {
  it('derives dues from APPROVED expense allocations only', async () => {
    const d = await ok(call('GET', `/months/${jan}/dues`));
    expect(d.totals).toEqual({ totalDue: '300.00', paidAmount: '0.00', remainingAmount: '300.00' });
    expect(await duesOf(jan)).toEqual({ A: '200.00', B: '100.00' });
  });
});

describe('due adjustments', () => {
  let bPlus: string;

  it('adds a positive adjustment and subtracts a negative one', async () => {
    bPlus = (await ok(call('POST', '/adjustments', { personId: P.B, monthId: jan, amount: '50', kind: 'OTHER', reason: 'غرامة تأخير' }), 201)).id;
    await ok(call('POST', '/adjustments', { personId: P.A, monthId: jan, amount: '-150', kind: 'CORRECTION', reason: 'خصم متفق عليه' }), 201);
    expect(await duesOf(jan)).toEqual({ A: '50.00', B: '150.00' });
  });

  it('rejects a discount that would make the due negative (no credit balance)', async () => {
    const res = await call('POST', '/adjustments', { personId: P.A, monthId: jan, amount: '-60', kind: 'CORRECTION', reason: 'خصم زيادة' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('DUE_WOULD_BE_NEGATIVE');
    expect(await duesOf(jan)).toEqual({ A: '50.00', B: '150.00' });
  });

  it('rejects a negative adjustment for a person with no dues in the month', async () => {
    const res = await call('POST', '/adjustments', { personId: P.C, monthId: jan, amount: '-1', kind: 'OTHER', reason: 'تجربة' });
    expect(res.body.code).toBe('DUE_WOULD_BE_NEGATIVE');
  });

  it('validates the amount and reason', async () => {
    const res = await call('POST', '/adjustments', { personId: P.A, monthId: jan, amount: '0', kind: 'OTHER', reason: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.details.map((d: any) => d.path)).toEqual(expect.arrayContaining(['amount', 'reason']));
  });

  it('only ADMIN reverses an adjustment; reversed adjustments stop counting', async () => {
    expect((await call('POST', `/adjustments/${bPlus}/reverse`, { reason: 'اتسجلت غلط' })).status).toBe(403);
    const reversed = await ok(call('POST', `/adjustments/${bPlus}/reverse`, { reason: 'اتسجلت غلط' }, admin));
    expect(reversed.status).toBe('REVERSED');
    expect(await duesOf(jan)).toEqual({ A: '50.00', B: '100.00' });
    expect((await call('POST', `/adjustments/${bPlus}/reverse`, { reason: 'تاني مرة' }, admin)).body.code).toBe('ADJUSTMENT_NOT_POSTED');
  });

  it('blocks reversing an expense when it would leave a negative due', async () => {
    // A has -150 adjustment and 200 from the expense; removing the expense → -150
    const res = await call('POST', `/expenses/${expenseId}/reverse`, { reason: 'تجربة' }, admin);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('DUE_WOULD_BE_NEGATIVE');
    expect((await ok(call('GET', `/expenses/${expenseId}`))).approvalStatus).toBe('APPROVED');
  });

  it('a reversed expense no longer counts in dues', async () => {
    const e = await ok(
      call('POST', '/expenses', {
        monthId: jan, expenseDate: '2026-01-07', name: 'مؤقت', allocationMethod: 'PER_APARTMENT_RATE', uniformRate: '10', participantPersonIds: [P.B],
      }),
      201,
    );
    await ok(call('POST', `/expenses/${e.id}/approve`, {}));
    expect((await duesOf(jan)).B).toBe('110.00');
    await ok(call('POST', `/expenses/${e.id}/reverse`, { reason: 'اتسجل غلط' }, admin));
    expect((await duesOf(jan)).B).toBe('100.00');
  });

  it('adjustments are never deleted or edited (DB)', async () => {
    await expect(sql`DELETE FROM due_adjustments`.execute(t.db)).rejects.toThrow(/cannot be deleted/);
    await expect(sql`UPDATE due_adjustments SET amount = 1`.execute(t.db)).rejects.toThrow(/can only be reversed/);
  });
});

describe('opening balances', () => {
  it('lists every person with zero before anything is entered; the period is the month before the start', async () => {
    const o = await ok(call('GET', '/opening-balances'));
    expect(o.period).toEqual({ year: 2025, month: 12 });
    expect(o.reasonRequired).toBe(false);
    expect(o.persons.map((p: any) => p.amount)).toEqual(['0.00', '0.00', '0.00']);
  });

  it('sets and changes a balance by posting the difference; history is kept', async () => {
    await ok(call('PUT', `/opening-balances/${P.A}`, { amount: '1000' }));
    const o = await ok(call('PUT', `/opening-balances/${P.A}`, { amount: '800' }));
    expect(o.persons.find((p: any) => p.personName === 'A').amount).toBe('800.00');
    expect(o.total).toBe('800.00');

    const rows = await t.db.selectFrom('due_adjustments').select(['amount', 'kind']).where('kind', '=', 'OPENING').orderBy('created_at').execute();
    expect(rows.map((r) => r.amount)).toEqual(['1000.00', '-200.00']);

    // Same value again → no new row
    await ok(call('PUT', `/opening-balances/${P.A}`, { amount: '800' }));
    expect(await t.db.selectFrom('due_adjustments').select('id').where('kind', '=', 'OPENING').execute()).toHaveLength(2);
  });

  it('the opening period is not a regular month', async () => {
    const months = await ok<any[]>(call('GET', '/months'));
    expect(months.map((x) => `${x.year}-${x.month}`)).toEqual(['2026-1']);
    expect(await ok(call('GET', '/months/next'))).toMatchObject({ year: 2026, month: 2 });

    const opening = await t.db.selectFrom('accounting_months').select('id').where('period_type', '=', 'OPENING').executeTakeFirstOrThrow();
    const res = await call('POST', '/expenses', {
      monthId: opening.id, expenseDate: '2025-12-01', name: 'x', allocationMethod: 'EQUAL_PER_APARTMENT', totalAmount: '10', participantPersonIds: [P.A],
    });
    expect(res.body.code).toBe('MONTH_NOT_EDITABLE');
    const adj = await call('POST', '/adjustments', { personId: P.A, monthId: opening.id, amount: '10', kind: 'OTHER', reason: 'تجربة' });
    expect(adj.status).toBe(422);
  });

  it('requires a reason after setup is completed', async () => {
    await ok(call('POST', '/setup/complete', undefined, admin));
    const noReason = await call('PUT', `/opening-balances/${P.B}`, { amount: '300' });
    expect(noReason.status).toBe(422);
    expect(noReason.body.code).toBe('REASON_REQUIRED');
    const o = await ok(call('PUT', `/opening-balances/${P.B}`, { amount: '300', reason: 'اكتشفنا مديونية قديمة' }));
    expect(o.reasonRequired).toBe(true);
    expect(o.persons.find((p: any) => p.personName === 'B').amount).toBe('300.00');
  });
});

describe('person statement', () => {
  it('shows the opening balance first, then each month with expenses and adjustments', async () => {
    const s = await ok(call('GET', `/persons/${P.A}/statement`));
    expect(s.summary).toEqual({
      totalDue: '850.00', // 800 opening + 50 January
      totalPaid: '0.00',
      outstanding: '850.00',
      extraContributions: '0.00',
      openingBalance: '800.00',
      residentCredit: '0.00',
    });
    expect(s.months.map((x: any) => [x.periodType, x.year, x.month, x.totalDue])).toEqual([
      ['OPENING', 2025, 12, '800.00'],
      ['REGULAR', 2026, 1, '50.00'],
    ]);
    const janRow = s.months[1];
    expect(janRow.expenses).toEqual([{ expenseId, name: 'كهرباء', apartmentCount: 2, amount: '200.00' }]);
    expect(janRow.adjustments.map((a: any) => [a.amount, a.status])).toEqual([['-150.00', 'POSTED']]);
  });
});

describe('frozen months', () => {
  it('blocks adjustments in a READY month (API and DB)', async () => {
    await ok(call('POST', `/months/${jan}/status`, { status: 'ACTIVE' }));
    await ok(call('POST', `/months/${jan}/status`, { status: 'READY' }));
    const res = await call('POST', '/adjustments', { personId: P.B, monthId: jan, amount: '5', kind: 'OTHER', reason: 'متأخر' });
    expect(res.body.code).toBe('MONTH_NOT_EDITABLE');
    await expect(
      sql`INSERT INTO due_adjustments (person_id, accounting_month_id, kind, amount, reason) VALUES (${P.B}, ${jan}, 'OTHER', 5, 'direct')`.execute(t.db),
    ).rejects.toThrow(/adjustments cannot change/);
  });
});

describe('opening period follows the start month', () => {
  it('moves with the system start date while no regular month exists', async () => {
    const t2 = await createTestContext();
    try {
      await bootstrapBuilding(t2);
      const adm = (await login(t2, ADMIN.email, ADMIN.password)).accessToken;
      const p = (await t2.call('POST', '/persons', { token: adm, body: { fullName: 'x' } })).body.id;
      await t2.call('PUT', `/opening-balances/${p}`, { token: adm, body: { amount: '100' } });
      expect((await t2.call('PATCH', '/building', { token: adm, body: { systemStartDate: '2026-11-01' } })).status).toBe(200);
      const o = (await t2.call('GET', '/opening-balances', { token: adm })).body;
      expect(o.period).toEqual({ year: 2026, month: 10 });
      expect(o.total).toBe('100.00');
      // and a person with an opening balance cannot be deleted
      expect((await t2.call('DELETE', `/persons/${p}`, { token: adm })).body.code).toBe('PERSON_IN_USE');
    } finally {
      await t2.close();
    }
  });
});
