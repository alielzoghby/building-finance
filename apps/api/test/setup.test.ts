import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, bootstrapBuilding, createTestContext, createUser, login, type TestContext } from './helpers';

let t: TestContext;
let admin: string;
let acc: string;

async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}
const call = (method: string, path: string, body?: unknown, token = acc) => t.call(method, path, { token, body });

async function person(name: string) {
  return (await ok(call('POST', '/persons', { fullName: name }), 201)).id as string;
}
async function apartment(n: string, personId?: string) {
  return ok(
    call('POST', '/apartments', {
      apartmentNumber: n,
      floorNumber: 1,
      ...(personId ? { initialAssignment: { personId, validFrom: '2026-01-01' } } : {}),
    }),
    201,
  );
}
async function auditCount(entityId: string) {
  const r = await t.db.selectFrom('audit_logs').select((eb) => eb.fn.countAll<string>().as('n')).where('entity_id', '=', entityId).executeTakeFirstOrThrow();
  return Number(r.n);
}

beforeAll(async () => {
  t = await createTestContext();
  await bootstrapBuilding(t);
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  acc = (await createUser(t, admin, 'ACCOUNTANT', 'acc@example.com')).token;
});
afterAll(async () => {
  await t.close();
});

describe('setup mode', () => {
  it('a new building starts in setup mode with a checklist', async () => {
    const p = await person('بدون شقة');
    await apartment('99');
    const s = await ok(call('GET', '/setup'));
    expect(s.status).toBe('IN_SETUP');
    expect(s.canReopen).toBe(false);
    expect(s.checklist.apartmentsWithoutResponsible).toContain('99');
    expect(s.checklist.personsWithoutApartments).toContain('بدون شقة');
    expect((await ok(call('GET', '/building'))).setupStatus).toBe('IN_SETUP');
    await ok(call('DELETE', `/persons/${p}`), 204);
  });

  it('deletes a person with their assignments and leaves no trace', async () => {
    const p = await person('غلط');
    const a = await apartment('1', p);
    const assignmentId = a.currentAssignment.id;
    expect(await auditCount(p)).toBeGreaterThan(0);

    await ok(call('DELETE', `/persons/${p}`), 204);

    expect((await call('GET', `/persons/${p}`)).status).toBe(404);
    expect(await auditCount(p)).toBe(0);
    expect(await auditCount(assignmentId)).toBe(0);
    const apt = await ok(call('GET', `/apartments/${a.id}`));
    expect(apt.assignments).toEqual([]); // the apartment itself stays
  });

  it('deletes an apartment with its assignments and no trace', async () => {
    const p = await person('ساكن');
    const a = await apartment('2', p);
    await ok(call('DELETE', `/apartments/${a.id}`), 204);
    expect((await call('GET', `/apartments/${a.id}`)).status).toBe(404);
    expect(await auditCount(a.id)).toBe(0);
    expect((await ok(call('GET', `/persons/${p}`))).currentApartments).toEqual([]);
  });

  it('rewrites or deletes a single assignment freely', async () => {
    const p1 = await person('أ');
    const p2 = await person('ب');
    const a = await apartment('3', p1);
    const aid = a.currentAssignment.id;

    const edited = await ok(
      call('PUT', `/apartments/${a.id}/assignments/${aid}`, { personId: p2, validFrom: '2025-12-01', validTo: null }),
    );
    expect(edited.assignments).toHaveLength(1);
    expect(edited.assignments[0]).toMatchObject({ personId: p2, validFrom: '2025-12-01', validTo: null });

    const removed = await ok(call('DELETE', `/apartments/${a.id}/assignments/${aid}`));
    expect(removed.assignments).toEqual([]);
    expect(await auditCount(aid)).toBe(0);
  });

  it('still rejects overlapping assignments in setup mode', async () => {
    const p1 = await person('ج');
    const p2 = await person('د');
    const a = await apartment('4', p1);
    await ok(call('POST', `/apartments/${a.id}/assignments/change`, { personId: p2, effectiveFrom: '2026-06-01', reason: 'نقل' }));
    const detail = await ok(call('GET', `/apartments/${a.id}`));
    const older = detail.assignments.find((x: any) => x.personId === p1);
    const res = await call('PUT', `/apartments/${a.id}/assignments/${older.id}`, { personId: p1, validFrom: '2026-01-01', validTo: null });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ASSIGNMENT_OVERLAP');
  });

  it('removes a deleted person from recurring templates automatically', async () => {
    const p1 = await person('هـ');
    const p2 = await person('و');
    await apartment('5', p1);
    await apartment('6', p2);
    const tpl = await ok(
      call('POST', '/expense-templates', {
        name: 'البواب',
        allocationMethod: 'EQUAL_PER_APARTMENT',
        defaultAmount: '300',
        participantPersonIds: [p1, p2],
        validFrom: '2026-01-01',
      }),
      201,
    );
    await ok(call('DELETE', `/persons/${p2}`), 204);
    const after = await ok(call('GET', `/expense-templates/${tpl.id}`));
    expect(after.participants.map((p: any) => p.personId)).toEqual([p1]);
  });

  it('cannot delete a person or apartment already used in a monthly expense', async () => {
    const p = await person('مستخدم');
    const a = await apartment('7', p);
    const month = await ok(call('POST', '/months', { year: 2026, month: 1 }), 201);
    await ok(
      call('POST', '/expenses', {
        monthId: month.id,
        expenseDate: '2026-01-05',
        name: 'تجربة',
        allocationMethod: 'EQUAL_PER_APARTMENT',
        totalAmount: '10',
        participantPersonIds: [p],
      }),
      201,
    );
    const delPerson = await call('DELETE', `/persons/${p}`);
    expect(delPerson.status).toBe(422);
    expect(delPerson.body.code).toBe('PERSON_IN_USE');

    // Apartment is referenced only once an expense is approved (allocations) or has custom rates
    const exp = (await ok<any[]>(call('GET', `/months/${month.id}/expenses`))).find((e) => e.name === 'تجربة');
    await ok(call('POST', `/expenses/${exp.id}/approve`, {}));
    const delApt = await call('DELETE', `/apartments/${a.id}`);
    expect(delApt.status).toBe(422);
    expect(delApt.body.code).toBe('APARTMENT_IN_USE');
  });

  it('only ADMIN completes setup; then deletes are blocked (API and DB)', async () => {
    expect((await call('POST', '/setup/complete')).status).toBe(403);
    const s = await ok(call('POST', '/setup/complete', undefined, admin));
    expect(s.status).toBe('COMPLETED');
    expect(s.canReopen).toBe(false); // a month already exists
    expect((await call('POST', '/setup/complete', undefined, admin)).body.code).toBe('SETUP_ALREADY_COMPLETED');

    const p = await person('بعد الاعتماد');
    const del = await call('DELETE', `/persons/${p}`);
    expect(del.status).toBe(422);
    expect(del.body.code).toBe('SETUP_COMPLETED');
    await expect(sql`DELETE FROM persons WHERE id = ${p}`.execute(t.db)).rejects.toThrow(/after setup is completed/);
    await expect(sql`DELETE FROM audit_logs WHERE entity_id = ${p}`.execute(t.db)).rejects.toThrow(/append-only/);

    const reopen = await call('POST', '/setup/reopen', undefined, admin);
    expect(reopen.status).toBe(422);
    expect(reopen.body.code).toBe('SETUP_CANNOT_REOPEN');
  });
});

describe('bulk apartment creation', () => {
  it('creates 12 floors × 2 apartments (floor-based numbers) all at once, without responsible persons', async () => {
    const t2 = await createTestContext();
    try {
      await bootstrapBuilding(t2);
      const adm = (await login(t2, ADMIN.email, ADMIN.password)).accessToken;
      const body = { floors: 12, perFloor: 2, startFloor: 1, numbering: 'FLOOR_BASED' };
      const res = await t2.call('POST', '/apartments/bulk', { token: adm, body });
      expect(res.status).toBe(201);
      expect(res.body.created).toBe(24);

      const list = (await t2.call('GET', '/apartments', { token: adm })).body;
      expect(list).toHaveLength(24);
      expect(list.slice(0, 3).map((a: any) => [a.apartmentNumber, a.floorNumber])).toEqual([['101', 1], ['102', 1], ['201', 2]]);
      expect(list.at(-1)).toMatchObject({ apartmentNumber: '1202', floorNumber: 12, currentAssignment: null });

      // All-or-nothing: overlapping numbers → nothing created
      const again = await t2.call('POST', '/apartments/bulk', {
        token: adm,
        body: { floors: 13, perFloor: 2, startFloor: 1, numbering: 'FLOOR_BASED' },
      });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('APARTMENT_NUMBERS_TAKEN');
      expect(again.body.details.apartmentNumbers).toHaveLength(24);
      expect((await t2.call('GET', '/apartments', { token: adm })).body).toHaveLength(24);

      const tooMany = await t2.call('POST', '/apartments/bulk', {
        token: adm,
        body: { floors: 100, perFloor: 10, startFloor: 1, numbering: 'SEQUENTIAL' },
      });
      expect(tooMany.status).toBe(400);
    } finally {
      await t2.close();
    }
  });
});

describe('changing the system start month', () => {
  it('is allowed (ADMIN) only while no month exists', async () => {
    const t2 = await createTestContext();
    try {
      await bootstrapBuilding(t2); // starts 2026-01-01
      const adm = (await login(t2, ADMIN.email, ADMIN.password)).accessToken;
      const bad = await t2.call('PATCH', '/building', { token: adm, body: { systemStartDate: '2026-11-15' } });
      expect(bad.status).toBe(400);

      const okRes = await t2.call('PATCH', '/building', { token: adm, body: { systemStartDate: '2026-11-01' } });
      expect(okRes.status).toBe(200);
      expect(okRes.body.systemStartDate).toBe('2026-11-01');
      expect((await t2.call('GET', '/months/next', { token: adm })).body).toMatchObject({ year: 2026, month: 11 });

      await t2.call('POST', '/months', { token: adm, body: { year: 2026, month: 11 } });
      const locked = await t2.call('PATCH', '/building', { token: adm, body: { systemStartDate: '2026-10-01' } });
      expect(locked.status).toBe(422);
      expect(locked.body.code).toBe('START_DATE_LOCKED');
      expect((await t2.call('GET', '/setup', { token: adm })).body.canChangeStartDate).toBe(false);
    } finally {
      await t2.close();
    }
  });
});

describe('months that have not started', () => {
  it('cannot be opened before their first day', async () => {
    const t2 = await createTestContext();
    try {
      await bootstrapBuilding(t2);
      const adm = (await login(t2, ADMIN.email, ADMIN.password)).accessToken;
      await t2.call('PATCH', '/building', { token: adm, body: { systemStartDate: '2099-01-01' } });
      const next = (await t2.call('GET', '/months/next', { token: adm })).body;
      expect(next).toEqual({ year: 2099, month: 1, startsOn: '2099-01-01', canCreate: false });
      const res = await t2.call('POST', '/months', { token: adm, body: { year: 2099, month: 1 } });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('MONTH_NOT_STARTED');
    } finally {
      await t2.close();
    }
  });
});

describe('deleting a month opened by mistake', () => {
  it('ADMIN deletes the latest month with only drafts; months with financial data or not latest are protected', async () => {
    const t2 = await createTestContext();
    try {
      await bootstrapBuilding(t2); // start 2026-01
      const adm = (await login(t2, ADMIN.email, ADMIN.password)).accessToken;
      const a = (u: string, method = 'GET', body?: unknown) => t2.call(method, u, { token: adm, body });
      const p = (await a('/persons', 'POST', { fullName: 'x' })).body.id;
      await a('/apartments', 'POST', { apartmentNumber: '1', floorNumber: 1, initialAssignment: { personId: p, validFrom: '2026-01-01' } });
      await a('/expense-templates', 'POST', { name: 'نظافة', allocationMethod: 'EQUAL_PER_APARTMENT', defaultAmount: '100', participantPersonIds: [p], validFrom: '2026-01-01' });
      const jan = (await a('/months', 'POST', { year: 2026, month: 1 })).body.id;
      const feb = (await a('/months', 'POST', { year: 2026, month: 2 })).body.id;

      expect((await a(`/months/${jan}`, 'DELETE')).body.code).toBe('MONTH_NOT_LATEST');
      const acc = await createUser(t2, adm, 'ACCOUNTANT', 'acc2@example.com');
      expect((await t2.call('DELETE', `/months/${feb}`, { token: acc.token })).status).toBe(403);

      expect((await a(`/months/${feb}`, 'DELETE')).status).toBe(204); // had one generated draft
      expect((await a('/months')).body.map((m: any) => m.month)).toEqual([1]);
      expect((await a('/months/next')).body).toMatchObject({ year: 2026, month: 2 });

      // January now has an approved expense → protected
      const [draft] = (await a(`/months/${jan}/expenses`)).body;
      await a(`/expenses/${draft.id}/approve`, 'POST', {});
      const blocked = await a(`/months/${jan}`, 'DELETE');
      expect(blocked.body.code).toBe('MONTH_HAS_DATA');
    } finally {
      await t2.close();
    }
  });
});

describe('reopening setup before the first month', () => {
  it('can reopen while no month exists, and deletes work again', async () => {
    const t2 = await createTestContext();
    try {
      await bootstrapBuilding(t2);
      const adm = (await login(t2, ADMIN.email, ADMIN.password)).accessToken;
      const p = (await t2.call('POST', '/persons', { token: adm, body: { fullName: 'x' } })).body.id;
      const done = await t2.call('POST', '/setup/complete', { token: adm });
      expect(done.body.canReopen).toBe(true);
      expect((await t2.call('DELETE', `/persons/${p}`, { token: adm })).status).toBe(422);

      const reopened = await t2.call('POST', '/setup/reopen', { token: adm });
      expect(reopened.body.status).toBe('IN_SETUP');
      expect((await t2.call('DELETE', `/persons/${p}`, { token: adm })).status).toBe(204);
    } finally {
      await t2.close();
    }
  });
});
