import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, bootstrapBuilding, createTestContext, createUser, login, type TestContext } from './helpers';

let t: TestContext;
let admin: string;
let acc: string;
let viewer: string;
const P: Record<string, string> = {}; // person ids
const A: Record<string, string> = {}; // apartment ids by number
let cleaningTemplate: string;
const months: Record<string, string> = {}; // 'YYYY-MM' → id

async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}

const post = (path: string, body: unknown, token = acc) => t.call('POST', path, { token, body });
const put = (path: string, body: unknown, token = acc) => t.call('PUT', path, { token, body });
const get = (path: string, token = acc) => t.call('GET', path, { token });

async function createMonth(year: number, month: number) {
  const m = await ok(post('/months', { year, month }), 201);
  months[`${year}-${String(month).padStart(2, '0')}`] = m.id;
  return m;
}

async function variableExpense(monthKey: string, body: Record<string, unknown>) {
  return ok(
    post('/expenses', { monthId: months[monthKey], expenseDate: `${monthKey}-10`, name: 'مصروف', ...body }),
    201,
  );
}

const allIds = () => [P.ahmed, P.mohamed, P.mahmoud];

beforeAll(async () => {
  t = await createTestContext();
  await bootstrapBuilding(t); // system start 2026-01-01
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  acc = (await createUser(t, admin, 'ACCOUNTANT', 'acc@example.com')).token;
  viewer = (await createUser(t, admin, 'VIEWER', 'viewer@example.com')).token;

  // Scenario D: Ahmed 2 apartments, Mohamed 1, Mahmoud 3
  for (const name of ['ahmed', 'mohamed', 'mahmoud', 'ali', 'noApartments']) {
    P[name] = (await ok(post('/persons', { fullName: name }), 201)).id;
  }
  const owners: [string, string][] = [
    ['1', 'ahmed'], ['2', 'ahmed'], ['3', 'mohamed'], ['4', 'mahmoud'], ['5', 'mahmoud'], ['6', 'mahmoud'],
  ];
  for (const [n, owner] of owners) {
    A[n] = (
      await ok(
        post('/apartments', { apartmentNumber: n, floorNumber: 1, initialAssignment: { personId: P[owner], validFrom: '2026-01-01' } }),
        201,
      )
    ).id;
  }

  // Recurring cleaning expense, 500 equally on everyone
  cleaningTemplate = (
    await ok(
      post('/expense-templates', {
        name: 'النظافة',
        allocationMethod: 'EQUAL_PER_APARTMENT',
        defaultAmount: '500',
        participantPersonIds: allIds(),
        validFrom: '2026-01-01',
      }),
      201,
    )
  ).id;
});

afterAll(async () => {
  await t.close();
});

describe('accounting months', () => {
  it('starts at the system start month and must be created in sequence', async () => {
    expect(await ok(get('/months/next'))).toMatchObject({ year: 2026, month: 1 });
    const skip = await post('/months', { year: 2026, month: 2 });
    expect(skip.status).toBe(409);
    expect(skip.body.code).toBe('MONTH_NOT_NEXT');
    expect(skip.body.details.expected).toEqual({ year: 2026, month: 1 });

    const jan = await createMonth(2026, 1);
    expect(jan.status).toBe('OPEN');
    const dup = await post('/months', { year: 2026, month: 1 });
    expect(dup.status).toBe(409);
    expect(await ok(get('/months/next'))).toMatchObject({ year: 2026, month: 2 });
  });

  it('does not let a VIEWER create months', async () => {
    expect((await post('/months', { year: 2026, month: 2 }, viewer)).status).toBe(403);
  });

  it('allows only OPEN→ACTIVE→READY→ACTIVE transitions', async () => {
    const id = months['2026-01']!;
    const bad = await post(`/months/${id}/status`, { status: 'READY' });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('INVALID_STATUS_TRANSITION');
    expect((await ok(post(`/months/${id}/status`, { status: 'ACTIVE' }))).status).toBe('ACTIVE');
    expect((await ok(post(`/months/${id}/status`, { status: 'READY' }))).status).toBe('READY');
    expect((await ok(post(`/months/${id}/status`, { status: 'ACTIVE' }))).status).toBe('ACTIVE');
  });

  it('lists the persons with apartments on day 1 as participant options', async () => {
    const opts = await ok<any[]>(get(`/months/${months['2026-01']}/participant-options`));
    const byId = Object.fromEntries(opts.map((o) => [o.personId, o.apartments.length]));
    expect(byId).toEqual({ [P.ahmed!]: 2, [P.mohamed!]: 1, [P.mahmoud!]: 3 });
  });
});

describe('recurring generation (BRD §4.1)', () => {
  it('generated the January cleaning expense once, as a DRAFT linked to its template', async () => {
    const list = await ok<any[]>(get(`/months/${months['2026-01']}/expenses`));
    const cleaning = list.filter((e) => e.name === 'النظافة');
    expect(cleaning).toHaveLength(1);
    expect(cleaning[0]).toMatchObject({ expenseType: 'RECURRING', approvalStatus: 'DRAFT', totalAmount: '500.00', participantCount: 3 });

    const again = await ok(post(`/months/${months['2026-01']}/generate-recurring`, {}));
    expect(again).toEqual({ created: 0, skipped: 1 });
    expect((await ok<any[]>(get(`/months/${months['2026-01']}/expenses`))).filter((e) => e.name === 'النظافة')).toHaveLength(1);
  });

  it('a DRAFT does not have allocations; approval freezes the snapshot', async () => {
    const [cleaning] = await ok<any[]>(get(`/months/${months['2026-01']}/expenses`));
    const draft = await ok(get(`/expenses/${cleaning.id}`));
    expect(draft.allocations).toEqual([]);
    expect(draft.participants.every((p: any) => p.amount === null)).toBe(true);

    const approved = await ok(post(`/expenses/${cleaning.id}/approve`, {}));
    expect(approved.approvalStatus).toBe('APPROVED');
    expect(approved.allocations).toHaveLength(6);
    // 500 / 6 = 83.33 rem 2 piastres → apartments 1 and 2 get 83.34
    expect(approved.allocations.map((a: any) => [a.apartmentNumber, a.amount])).toEqual([
      ['1', '83.34'], ['2', '83.34'], ['3', '83.33'], ['4', '83.33'], ['5', '83.33'], ['6', '83.33'],
    ]);
    const byPerson = Object.fromEntries(approved.participants.map((p: any) => [p.personName, [p.apartmentCount, p.amount]]));
    expect(byPerson).toEqual({ ahmed: [2, '166.68'], mohamed: [1, '83.33'], mahmoud: [3, '249.99'] });

    const again = await post(`/expenses/${cleaning.id}/approve`, {});
    expect(again.status).toBe(422);
    expect(again.body.code).toBe('EXPENSE_NOT_DRAFT');
  });

  it('Scenario F: changing February does not change January; editing the template changes neither', async () => {
    await createMonth(2026, 2);
    const [feb] = await ok<any[]>(get(`/months/${months['2026-02']}/expenses`));
    expect(feb).toMatchObject({ name: 'النظافة', totalAmount: '500.00', approvalStatus: 'DRAFT' });

    const febEdited = await ok(
      put(`/expenses/${feb.id}`, {
        name: 'النظافة',
        expenseDate: '2026-02-01',
        allocationMethod: 'EQUAL_PER_APARTMENT',
        totalAmount: '600',
        participantPersonIds: allIds(),
      }),
    );
    expect(febEdited.totalAmount).toBe('600.00');

    const [jan] = await ok<any[]>(get(`/months/${months['2026-01']}/expenses`));
    expect(jan.totalAmount).toBe('500.00');

    // Template edit: history untouched
    await ok(
      put(`/expense-templates/${cleaningTemplate}`, {
        name: 'النظافة',
        allocationMethod: 'EQUAL_PER_APARTMENT',
        defaultAmount: '700',
        participantPersonIds: allIds(),
        validFrom: '2026-01-01',
      }),
    );
    expect((await ok(get(`/expenses/${jan.id}`))).totalAmount).toBe('500.00');
    expect((await ok(get(`/expenses/${feb.id}`))).totalAmount).toBe('600.00');
  });

  it('"apply to template" copies a month back to its template', async () => {
    const [feb] = await ok<any[]>(get(`/months/${months['2026-02']}/expenses`));
    const tpl = await ok(post(`/expenses/${feb.id}/apply-to-template`, {}));
    expect(tpl.defaultAmount).toBe('600.00');
  });
});

describe('variable expenses and the three methods', () => {
  it('Scenario D: equal split 1,200 → Ahmed 400, Mohamed 200, Mahmoud 600', async () => {
    const e = await variableExpense('2026-02', {
      name: 'إصلاح موتور المياه',
      allocationMethod: 'EQUAL_PER_APARTMENT',
      totalAmount: '1200',
      participantPersonIds: allIds(),
    });
    expect(e).toMatchObject({ expenseType: 'VARIABLE', approvalStatus: 'DRAFT', totalAmount: '1200.00' });

    const preview = await ok(get(`/expenses/${e.id}/preview`));
    expect(preview.ok).toBe(true);
    expect(Object.fromEntries(preview.persons.map((p: any) => [p.personName, p.amount]))).toEqual({
      ahmed: '400.00',
      mohamed: '200.00',
      mahmoud: '600.00',
    });

    const approved = await ok(post(`/expenses/${e.id}/approve`, {}));
    expect(Object.fromEntries(approved.participants.map((p: any) => [p.personName, p.amount]))).toEqual({
      ahmed: '400.00',
      mohamed: '200.00',
      mahmoud: '600.00',
    });
  });

  it('Scenario H: 1,000 over 3 apartments → 333.34 + 333.33 + 333.33', async () => {
    const e = await variableExpense('2026-02', {
      allocationMethod: 'EQUAL_PER_APARTMENT',
      totalAmount: '1000',
      participantPersonIds: [P.ahmed, P.mohamed],
    });
    const approved = await ok(post(`/expenses/${e.id}/approve`, {}));
    expect(approved.allocations.map((a: any) => a.amount)).toEqual(['333.34', '333.33', '333.33']);
    expect(approved.totalAmount).toBe('1000.00');
  });

  it('per-apartment rate: the total is computed (150 × 6 = 900)', async () => {
    const e = await variableExpense('2026-02', {
      allocationMethod: 'PER_APARTMENT_RATE',
      uniformRate: '150',
      participantPersonIds: allIds(),
    });
    expect(e.totalAmount).toBe('900.00');
    const approved = await ok(post(`/expenses/${e.id}/approve`, {}));
    expect(approved.totalAmount).toBe('900.00');
    expect(approved.participants.find((p: any) => p.personName === 'mahmoud').amount).toBe('450.00');
  });

  it('custom per-apartment rates: approval is blocked until every apartment has a rate', async () => {
    const e = await variableExpense('2026-02', {
      allocationMethod: 'CUSTOM_PER_APARTMENT',
      participantPersonIds: [P.ahmed, P.mohamed],
      apartmentRates: [{ apartmentId: A['1'], rate: '100' }],
    });
    const preview = await ok(get(`/expenses/${e.id}/preview`));
    expect(preview).toMatchObject({ ok: false, code: 'MISSING_APARTMENT_RATES' });
    const blocked = await post(`/expenses/${e.id}/approve`, {});
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe('ALLOCATION_INVALID');
    expect(blocked.body.details.reason).toBe('MISSING_APARTMENT_RATES');

    await ok(
      put(`/expenses/${e.id}`, {
        name: 'دهانات',
        expenseDate: '2026-02-15',
        allocationMethod: 'CUSTOM_PER_APARTMENT',
        participantPersonIds: [P.ahmed, P.mohamed],
        apartmentRates: [
          { apartmentId: A['1'], rate: '100' },
          { apartmentId: A['2'], rate: '250.5' },
          { apartmentId: A['3'], rate: '75' },
        ],
      }),
    );
    const approved = await ok(post(`/expenses/${e.id}/approve`, {}));
    expect(approved.totalAmount).toBe('425.50');
    expect(Object.fromEntries(approved.participants.map((p: any) => [p.personName, p.amount]))).toEqual({
      ahmed: '350.50',
      mohamed: '75.00',
    });
  });

  it('rejects approval when no participant has apartments (BRD §4.3)', async () => {
    const e = await variableExpense('2026-02', {
      allocationMethod: 'EQUAL_PER_APARTMENT',
      totalAmount: '50',
      participantPersonIds: [P.noApartments],
    });
    const res = await post(`/expenses/${e.id}/approve`, {});
    expect(res.status).toBe(422);
    expect(res.body.details.reason).toBe('NO_PARTICIPATING_APARTMENTS');
  });

  it('validates input', async () => {
    const res = await post('/expenses', {
      monthId: months['2026-02'],
      expenseDate: '2026-02-01',
      name: 'x',
      allocationMethod: 'EQUAL_PER_APARTMENT',
      totalAmount: '12.345',
      participantPersonIds: [],
    });
    expect(res.status).toBe(400);
    const paths = res.body.details.map((d: any) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['totalAmount', 'participantPersonIds']));

    const unknown = await post('/expenses', {
      monthId: months['2026-02'],
      expenseDate: '2026-02-01',
      name: 'x',
      allocationMethod: 'EQUAL_PER_APARTMENT',
      totalAmount: '10',
      participantPersonIds: ['00000000-0000-4000-8000-000000000000'],
    });
    expect(unknown.status).toBe(422);
    expect(unknown.body.code).toBe('UNKNOWN_PARTICIPANTS');
  });

  it('does not create a duplicate expense on a repeated submission', async () => {
    const body = {
      monthId: months['2026-02'],
      expenseDate: '2026-02-20',
      name: 'لمبات المدخل',
      allocationMethod: 'EQUAL_PER_APARTMENT',
      totalAmount: '90',
      participantPersonIds: allIds(),
    };
    const headers = { 'Idempotency-Key': 'expense-create-0001' };
    const a = await t.call('POST', '/expenses', { token: acc, body, headers });
    const b = await t.call('POST', '/expenses', { token: acc, body, headers });
    expect(b.body.id).toBe(a.body.id);
    const list = await ok<any[]>(get(`/months/${months['2026-02']}/expenses`));
    expect(list.filter((e) => e.name === 'لمبات المدخل')).toHaveLength(1);
  });
});

describe('snapshots and the day-1 assignment rule', () => {
  it('uses the responsible person on day 1 of the month and keeps old snapshots unchanged', async () => {
    const feb = await ok<any[]>(get(`/months/${months['2026-02']}/expenses`));
    const febCleaning = feb.find((e) => e.name === 'النظافة');
    await ok(post(`/expenses/${febCleaning.id}/approve`, {}));
    const febBefore = await ok(get(`/expenses/${febCleaning.id}`));

    // Apartment 3 moves from Mohamed to Ali on March 15 → Mohamed is still responsible on March 1
    await ok(
      post(`/apartments/${A['3']}/assignments/change`, { personId: P.ali, effectiveFrom: '2026-03-15', reason: 'بيع' }),
    );
    await createMonth(2026, 3);
    const mar = (await ok<any[]>(get(`/months/${months['2026-03']}/expenses`)))[0];
    const marApproved = await ok(post(`/expenses/${mar.id}/approve`, {}));
    expect(marApproved.totalAmount).toBe('600.00'); // template updated by "apply to template"
    expect(marApproved.allocations.find((a: any) => a.apartmentNumber === '3').personName).toBe('mohamed');

    // April: Ali is responsible on day 1 but is not a participant → apartment 3 is excluded
    await createMonth(2026, 4);
    const apr = (await ok<any[]>(get(`/months/${months['2026-04']}/expenses`)))[0];
    const aprApproved = await ok(post(`/expenses/${apr.id}/approve`, {}));
    expect(aprApproved.allocations).toHaveLength(5);
    expect(aprApproved.participants.find((p: any) => p.personName === 'mohamed')).toMatchObject({
      apartmentCount: 0,
      amount: '0.00',
    });
    expect(aprApproved.allocations.map((a: any) => a.amount)).toEqual(['120.00', '120.00', '120.00', '120.00', '120.00']);

    // February's snapshot did not change
    expect(await ok(get(`/expenses/${febCleaning.id}`))).toEqual(febBefore);
  });
});

describe('editing, cancelling and reversing', () => {
  it('editing an APPROVED expense requires a reason and re-snapshots it', async () => {
    const e = await variableExpense('2026-04', {
      name: 'صيانة الأسانسير',
      allocationMethod: 'EQUAL_PER_APARTMENT',
      totalAmount: '300',
      participantPersonIds: [P.ahmed],
    });
    await ok(post(`/expenses/${e.id}/approve`, {}));
    const body = {
      name: 'صيانة الأسانسير',
      expenseDate: '2026-04-10',
      allocationMethod: 'EQUAL_PER_APARTMENT',
      totalAmount: '400',
      participantPersonIds: [P.ahmed],
    };
    const noReason = await put(`/expenses/${e.id}`, body);
    expect(noReason.status).toBe(422);
    expect(noReason.body.code).toBe('REASON_REQUIRED');

    const edited = await ok(put(`/expenses/${e.id}`, { ...body, reason: 'الفاتورة النهائية' }));
    expect(edited.approvalStatus).toBe('APPROVED');
    expect(edited.allocations.map((a: any) => a.amount)).toEqual(['200.00', '200.00']);

    const audit = await t.db
      .selectFrom('audit_logs')
      .selectAll()
      .where('entity_id', '=', e.id)
      .where('action', '=', 'UPDATE')
      .executeTakeFirstOrThrow();
    expect(audit.reason).toBe('الفاتورة النهائية');
    expect((audit.old_values as any).allocations.map((a: any) => a.amount)).toEqual(['150.00', '150.00']);
  });

  it('a cancelled recurring DRAFT is kept and not generated again', async () => {
    await createMonth(2026, 5);
    const [may] = await ok<any[]>(get(`/months/${months['2026-05']}/expenses`));
    const cancelled = await ok(post(`/expenses/${may.id}/cancel`, { reason: 'مفيش نظافة الشهر ده' }));
    expect(cancelled.approvalStatus).toBe('CANCELLED');
    expect(await ok(post(`/months/${months['2026-05']}/generate-recurring`, {}))).toEqual({ created: 0, skipped: 1 });
    expect(await ok<any[]>(get(`/months/${months['2026-05']}/expenses`))).toHaveLength(1);
  });

  it('only ADMIN can reverse an approved expense; the snapshot is kept', async () => {
    const e = await variableExpense('2026-05', {
      allocationMethod: 'EQUAL_PER_APARTMENT',
      totalAmount: '60',
      participantPersonIds: [P.ahmed],
    });
    await ok(post(`/expenses/${e.id}/approve`, {}));
    expect((await post(`/expenses/${e.id}/reverse`, { reason: 'اتسجل غلط' })).status).toBe(403);
    const reversed = await ok(post(`/expenses/${e.id}/reverse`, { reason: 'اتسجل غلط' }, admin));
    expect(reversed.approvalStatus).toBe('REVERSED');
    expect(reversed.reversalReason).toBe('اتسجل غلط');
    expect(reversed.allocations).toHaveLength(2);
    // A reversed expense cannot be edited or reversed again
    expect((await post(`/expenses/${e.id}/reverse`, { reason: 'تاني' }, admin)).status).toBe(422);
  });
});

describe('READY months are frozen', () => {
  it('blocks adding, editing and approving expenses in a READY month (API and DB)', async () => {
    const id = months['2026-05']!;
    const draft = await variableExpense('2026-05', {
      allocationMethod: 'EQUAL_PER_APARTMENT',
      totalAmount: '10',
      participantPersonIds: [P.ahmed],
    });
    await ok(post(`/months/${id}/status`, { status: 'ACTIVE' }));
    await ok(post(`/months/${id}/status`, { status: 'READY' }));

    const add = await post('/expenses', {
      monthId: id,
      expenseDate: '2026-05-01',
      name: 'x',
      allocationMethod: 'EQUAL_PER_APARTMENT',
      totalAmount: '10',
      participantPersonIds: [P.ahmed],
    });
    expect(add.status).toBe(422);
    expect(add.body.code).toBe('MONTH_NOT_EDITABLE');
    expect((await post(`/expenses/${draft.id}/approve`, {})).body.code).toBe('MONTH_NOT_EDITABLE');

    // Database guard, independent of the API
    await expect(sql`UPDATE monthly_expenses SET name = 'hacked' WHERE id = ${draft.id}`.execute(t.db)).rejects.toThrow(
      /cannot be changed/,
    );
    // ...but the supplier payment status may still change (Phase 4)
    await sql`UPDATE monthly_expenses SET payment_status = 'PARTIAL' WHERE id = ${draft.id}`.execute(t.db);

    await ok(post(`/months/${id}/status`, { status: 'ACTIVE' }));
    expect((await ok(post(`/expenses/${draft.id}/approve`, {}))).approvalStatus).toBe('APPROVED');
  });
});

describe('database integrity', () => {
  it('rejects allocations that do not sum to the expense total (deferred check at commit)', async () => {
    const alloc = await t.db
      .selectFrom('expense_allocations as al')
      .innerJoin('monthly_expenses as e', 'e.id', 'al.expense_id')
      .innerJoin('accounting_months as m', 'm.id', 'e.accounting_month_id')
      .select(['al.id'])
      .where('m.status', 'in', ['OPEN', 'ACTIVE'])
      .where('e.approval_status', '=', 'APPROVED')
      .executeTakeFirstOrThrow();
    await expect(
      t.db.transaction().execute(async (trx) => {
        await sql`UPDATE expense_allocations SET allocated_amount = allocated_amount + 0.01 WHERE id = ${alloc.id}`.execute(trx);
      }),
    ).rejects.toThrow(/do not equal its total/);
  });

  it('never deletes monthly expenses', async () => {
    await expect(sql`DELETE FROM monthly_expenses`.execute(t.db)).rejects.toThrow(/cannot be deleted/);
  });

  it('APPROVED and DRAFT counts and totals appear on the month', async () => {
    const m = await ok(get(`/months/${months['2026-01']}`));
    expect(m.counts).toEqual({ draft: 0, approved: 1, cancelled: 0, reversed: 0 });
    expect(m.approvedTotal).toBe('500.00');
  });
});
