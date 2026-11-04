import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, bootstrapBuilding, createTestContext, createUser, login, type TestContext } from './helpers';

let t: TestContext;
let admin: string;
let viewer: string;
const P = {} as { abdo: string; sami: string; hany: string };
const T = {} as { elec: string; clean: string; water: string };
let jan: string;
let feb: string;
let k = 0;
const key = () => `msg-key-${++k}-${Date.now()}`;

async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}
const call = (method: string, path: string, body?: unknown, token = admin, headers?: Record<string, string>) =>
  t.call(method, path, { token, body, headers });

async function approveAll(monthId: string) {
  const list = await ok<any[]>(call('GET', `/months/${monthId}/expenses`));
  for (const e of list) if (e.approvalStatus === 'DRAFT') await ok(call('POST', `/expenses/${e.id}/approve`, {}));
  return list;
}

beforeAll(async () => {
  t = await createTestContext();
  await bootstrapBuilding(t); // start 2026-01
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  viewer = (await createUser(t, admin, 'VIEWER', 'viewer@example.com')).token;
  P.abdo = (await ok(call('POST', '/persons', { fullName: 'عبده' }), 201)).id;
  P.sami = (await ok(call('POST', '/persons', { fullName: 'سامي' }), 201)).id;
  P.hany = (await ok(call('POST', '/persons', { fullName: 'هاني' }), 201)).id;
  const owners = [P.abdo, P.abdo, P.abdo, P.abdo, P.abdo, P.sami, P.hany];
  for (const [i, personId] of owners.entries()) {
    await ok(call('POST', '/apartments', { apartmentNumber: String(i + 1), floorNumber: 1, initialAssignment: { personId, validFrom: '2026-01-01' } }), 201);
  }
  const everyone = [P.abdo, P.sami, P.hany];
  const tpl = async (name: string, amount: string, participantPersonIds: string[]) =>
    (
      await ok(
        call('POST', '/expense-templates', { name, allocationMethod: 'EQUAL_PER_APARTMENT', defaultAmount: amount, participantPersonIds, validFrom: '2026-01-01' }),
        201,
      )
    ).id as string;
  T.elec = await tpl('كهرباء', '700', everyone); // 100 / apartment
  T.clean = await tpl('نظافة', '322', everyone); // 46 / apartment
  T.water = await tpl('مياه', '300', [P.sami, P.hany]); // 150 real, 70 in the message

  await ok(call('PUT', '/treasury/opening/OPERATING', { amount: '5000' }));
  jan = (await ok(call('POST', '/months', { year: 2026, month: 1 }), 201)).id;
  const janList = await approveAll(jan);
  const byName = Object.fromEntries(janList.map((e) => [e.name, e.id]));
  const pay = (id: string, amount: string) =>
    ok(call('POST', `/expenses/${id}/payments`, { sources: [{ account: 'OPERATING', amount }], paidDate: '2026-01-20', method: 'CASH', confirmOverBudget: true }, admin, { 'Idempotency-Key': key() }), 201);
  await pay(byName['كهرباء'], '1500'); // over budget — the message shows what was spent
  await pay(byName['نظافة'], '200');
  feb = (await ok(call('POST', '/months', { year: 2026, month: 2 }), 201)).id;
  await approveAll(feb);
});
afterAll(async () => {
  await t.close();
});

describe('monthly WhatsApp message', () => {
  it('works with default settings (real amounts, previous month spending)', async () => {
    const m = await ok(call('GET', `/reports/monthly-message?duesMonthId=${feb}`, undefined, viewer));
    expect(m.spendMonth).toMatchObject({ month: 1 });
    expect(m.text).toContain('*مصاريف شهر 1');
    expect(m.text).toContain('- كهرباء 1500');
    expect(m.text).toContain('- نظافة 200');
    expect(m.text).toContain('- مياه 300'); // nothing spent yet → its budget
    expect(m.text).toContain('- شقق عبده (5): 146 (كهرباء ونظافة) = 146 جنيها لكل شقة، بإجمالي 730 جنيها للـ 5 شقق');
    expect(m.text).toContain('- باقي الشقق: 296 (كهرباء ومياه ونظافة) = 296 جنيها لكل شقة');
  });

  it('applies per-line settings: label, note, name-only and a fixed per-apartment amount', async () => {
    const viewerPut = await call('PUT', '/reports/message-settings', { greeting: 'x', lines: {} }, viewer);
    expect(viewerPut.status).toBe(403);
    await ok(
      call('PUT', '/reports/message-settings', {
        greeting: 'السلام عليكم\nمساء الخير',
        lines: {
          [T.clean!]: { label: 'تنظيف', spendingDisplay: 'SPENT', note: '(مره واحده)', perApartment: 'FROM_DUES' },
          [T.water!]: { label: 'مياه', spendingDisplay: 'NAME_ONLY', perApartment: 'FIXED', fixedAmount: '70' },
        },
      }),
    );
    const s = await ok(call('GET', '/reports/message-settings', undefined, viewer));
    expect(s.templates.map((x: any) => x.name).sort()).toEqual(['كهرباء', 'مياه', 'نظافة'].sort());
    expect(s.settings.lines[T.water!]).toMatchObject({ perApartment: 'FIXED', fixedAmount: '70' });

    const m = await ok(call('GET', `/reports/monthly-message?duesMonthId=${feb}&spendMonthId=${jan}`, undefined, viewer));
    expect(m.text).toBe(
      [
        'السلام عليكم',
        'مساء الخير',
        '',
        '*مصاريف شهر 1',
        '- كهرباء 1500',
        '- مياه',
        '- تنظيف 200 (مره واحده)',
        '',
        'إجمالي المطلوب 2 :',
        '- شقق عبده (5): 146 (كهرباء وتنظيف) = 146 جنيها لكل شقة، بإجمالي 730 جنيها للـ 5 شقق',
        '- باقي الشقق: 146 (كهرباء وتنظيف) + 70 (مياه) = 216 جنيها لكل شقة',
      ].join('\n'),
    );
  });

  it('rounding remainders do not split a group, amounts round up to whole pounds, a person line is count × per-apartment', async () => {
    // 15 / 7 apartments = 2.14, the 2 extra piastres go to apartments 1 and 2 (both عبده's).
    const e = await ok(
      call('POST', '/expenses', {
        monthId: feb,
        expenseDate: '2026-02-01',
        name: 'إضافي',
        allocationMethod: 'EQUAL_PER_APARTMENT',
        totalAmount: '15',
        participantPersonIds: [P.abdo, P.sami, P.hany],
      }),
      201,
    );
    await ok(call('POST', `/expenses/${e.id}/approve`, {}));
    const m = await ok(call('GET', `/reports/monthly-message?duesMonthId=${feb}`, undefined, viewer));
    const dues = m.text.split('إجمالي المطلوب 2 :\n')[1].split('\n');
    expect(dues).toEqual([
      '- شقق عبده (5): 149 (كهرباء وتنظيف وإضافي) = 149 جنيها لكل شقة، بإجمالي 745 جنيها للـ 5 شقق',
      '- باقي الشقق: 149 (كهرباء وتنظيف وإضافي) + 70 (مياه) = 219 جنيها لكل شقة',
    ]);
  });

  it('rejects invalid settings', async () => {
    const bad = await call('PUT', '/reports/message-settings', { greeting: '', lines: { 'not-a-uuid': { spendingDisplay: 'SPENT', perApartment: 'FIXED' } } });
    expect(bad.status).toBe(400);
  });

  it('dashboard lists every resident with their apartments', async () => {
    const d = await ok(call('GET', '/reports/dashboard', undefined, viewer));
    expect(d.residents.map((r: any) => [r.personName, r.apartments.length])).toEqual([
      ['عبده', 5],
      ['سامي', 1],
      ['هاني', 1],
    ]);
  });
});
