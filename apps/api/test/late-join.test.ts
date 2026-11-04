import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, bootstrapBuilding, createTestContext, createUser, login, type TestContext } from './helpers';

/**
 * Late responsibility for a vacant apartment (approved 2026-11-04): taken on or before the cutoff day
 * (default 5) → counts for that month after a review; later → from next month. Hand-overs between two
 * persons after day 1 do not change the month.
 */
let t: TestContext;
let admin: string;
let viewer: string;
const P = {} as Record<'A' | 'B' | 'C' | 'D' | 'E', string>;
const APT = {} as Record<'1' | '2' | '3' | '4', string>;
let jan: string;
let cleaningTemplate: string;
let k = 0;
const key = () => `lj-key-${++k}-${Date.now()}`;

async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}
const call = (method: string, path: string, body?: unknown, token = admin, headers?: Record<string, string>) => t.call(method, path, { token, body, headers });

beforeAll(async () => {
  t = await createTestContext();
  await bootstrapBuilding(t); // start 2026-01
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  viewer = (await createUser(t, admin, 'VIEWER', 'viewer@example.com')).token;
  for (const n of ['A', 'B', 'C', 'D', 'E'] as const) P[n] = (await ok(call('POST', '/persons', { fullName: n }), 201)).id;
  APT['1'] = (await ok(call('POST', '/apartments', { apartmentNumber: '1', floorNumber: 1, initialAssignment: { personId: P.A, validFrom: '2026-01-01' } }), 201)).id;
  APT['2'] = (await ok(call('POST', '/apartments', { apartmentNumber: '2', floorNumber: 1, initialAssignment: { personId: P.B, validFrom: '2026-01-01' } }), 201)).id;
  APT['3'] = (await ok(call('POST', '/apartments', { apartmentNumber: '3', floorNumber: 2 }), 201)).id; // vacant
  APT['4'] = (await ok(call('POST', '/apartments', { apartmentNumber: '4', floorNumber: 2 }), 201)).id; // vacant
  cleaningTemplate = (
    await ok(call('POST', '/expense-templates', { name: 'نظافة', allocationMethod: 'EQUAL_PER_APARTMENT', defaultAmount: '300', participantPersonIds: [P.A, P.B], validFrom: '2026-01-01' }), 201)
  ).id;
  await ok(call('POST', '/expense-templates', { name: 'مياه أ', allocationMethod: 'EQUAL_PER_APARTMENT', defaultAmount: '50', participantPersonIds: [P.A], validFrom: '2026-01-01' }), 201);
  jan = (await ok(call('POST', '/months', { year: 2026, month: 1 }), 201)).id;
  await ok(call('POST', `/months/${jan}/approve-drafts`, {}));
  await ok(call('POST', '/payments', { personId: P.B, amount: '150', receivedDate: '2026-01-02', method: 'CASH', mode: 'AUTO' }, admin, { 'Idempotency-Key': key() }), 201);
});
afterAll(async () => {
  await t.close();
});

describe('late responsibility for a vacant apartment', () => {
  it('the cutoff is a building setting (default 5), changed by an ADMIN only', async () => {
    expect((await ok(call('GET', '/building'))).lateJoinCutoffDay).toBe(5);
    expect((await call('PATCH', '/building', { lateJoinCutoffDay: 6 }, viewer)).status).toBe(403);
    expect((await call('PATCH', '/building', { lateJoinCutoffDay: 29 })).status).toBe(400);
  });

  it('taken on day 4 → counts for January and is offered for review', async () => {
    await ok(call('POST', `/apartments/${APT['3']}/assignments`, { personId: P.C, validFrom: '2026-01-04' }), 201);
    const opts = await ok<any[]>(call('GET', `/months/${jan}/participant-options`));
    expect(opts.find((o) => o.personId === P.C)?.apartments.map((a: any) => a.apartmentNumber)).toEqual(['3']);

    const lj = await ok(call('GET', `/apartments/${APT['3']}/late-join`, undefined, viewer));
    expect(lj).toMatchObject({ applicable: true, pending: true, cutoffDay: 5, person: { id: P.C }, month: { id: jan } });
    // Cleaning is shared by everybody else → suggested; water is only A's → not suggested
    const byName = Object.fromEntries(lj.expenses.map((e: any) => [e.name, [e.status, e.included, e.suggested]]));
    expect(byName).toEqual({ 'مياه أ': ['APPROVED', false, false], 'نظافة': ['APPROVED', false, true] });
    expect(lj.templates.find((x: any) => x.templateId === cleaningTemplate)).toMatchObject({ included: false, suggested: true });
  });

  it('dry run shows the new dues and moves nothing; then applying re-allocates the month', async () => {
    const lj = await ok(call('GET', `/apartments/${APT['3']}/late-join`));
    const body = { expenseIds: lj.expenses.filter((e: any) => e.suggested).map((e: any) => e.expenseId), templateIds: [cleaningTemplate] };
    expect((await call('POST', `/apartments/${APT['3']}/late-join?dryRun=1`, body, viewer)).status).toBe(403);

    const preview = await ok(call('POST', `/apartments/${APT['3']}/late-join?dryRun=1`, body));
    expect(preview.dryRun).toBe(true);
    expect(preview.changes).toEqual([
      { personId: P.C, personName: 'C', before: '0.00', after: '100.00' },
      { personId: P.A, personName: 'A', before: '200.00', after: '150.00' }, // 150 cleaning + 50 water → 100 + 50
      { personId: P.B, personName: 'B', before: '150.00', after: '100.00' },
    ]);
    // B had paid 150 → 50 too much: moved by the usual rule (no arrears → extra contribution)
    expect(preview.reallocations).toHaveLength(1);
    expect(preview.reallocations[0]).toMatchObject({ personId: P.B, moves: [{ amount: '50.00', to: null }] });
    expect((await ok(call('GET', `/apartments/${APT['3']}/late-join`))).pending).toBe(true); // nothing saved

    const done = await ok(call('POST', `/apartments/${APT['3']}/late-join`, body));
    expect(done.dryRun).toBe(false);
    expect(done.changes).toHaveLength(3);
    const after = await ok(call('GET', `/apartments/${APT['3']}/late-join`));
    expect(after.pending).toBe(false);
    expect(after.expenses.find((e: any) => e.name === 'نظافة').included).toBe(true);

    const statementC = await ok(call('GET', `/persons/${P.C}/statement`));
    expect(JSON.stringify(statementC)).toContain('100.00');
    // Coming months: the recurring cleaning now includes C
    const tpl = await ok(call('GET', `/expense-templates/${cleaningTemplate}`));
    expect(tpl.participants.map((p: any) => p.personId).sort()).toEqual([P.A, P.B, P.C].sort());
  });

  it('taken on day 6 → not this month (from next month)', async () => {
    await ok(call('POST', `/apartments/${APT['4']}/assignments`, { personId: P.D, validFrom: '2026-01-06' }), 201);
    const lj = await ok(call('GET', `/apartments/${APT['4']}/late-join`));
    expect(lj.applicable).toBe(false);
    const opts = await ok<any[]>(call('GET', `/months/${jan}/participant-options`));
    expect(opts.find((o) => o.personId === P.D)).toBeUndefined();
    const r = await call('POST', `/apartments/${APT['4']}/late-join`, { expenseIds: [], templateIds: [] });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('LATE_JOIN_NOT_APPLICABLE');
  });

  it('a hand-over between two persons after day 1 keeps the month with the day-1 person', async () => {
    await ok(call('POST', `/apartments/${APT['1']}/assignments/change`, { personId: P.E, effectiveFrom: '2026-01-03', reason: 'بيع الشقة' }));
    expect((await ok(call('GET', `/apartments/${APT['1']}/late-join`))).applicable).toBe(false);
    const opts = await ok<any[]>(call('GET', `/months/${jan}/participant-options`));
    expect(opts.find((o) => o.personId === P.A)?.apartments.map((a: any) => a.apartmentNumber)).toEqual(['1']);
    expect(opts.find((o) => o.personId === P.E)).toBeUndefined();
  });

  it('with cutoff 1 only the day-1 person counts', async () => {
    await ok(call('PATCH', '/building', { lateJoinCutoffDay: 1 }));
    expect((await ok(call('GET', `/apartments/${APT['3']}/late-join`))).applicable).toBe(false);
    await ok(call('PATCH', '/building', { lateJoinCutoffDay: 5 }));
  });
});
