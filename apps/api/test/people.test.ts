import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, bootstrapBuilding, createTestContext, createUser, login, type TestContext } from './helpers';

let t: TestContext;
let admin: string;
let accountant: string;
let viewer: string;

beforeAll(async () => {
  t = await createTestContext();
  await bootstrapBuilding(t);
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  accountant = (await createUser(t, admin, 'ACCOUNTANT', 'acc@example.com')).token;
  viewer = (await createUser(t, admin, 'VIEWER', 'viewer@example.com')).token;
});
afterAll(async () => {
  await t.close();
});

async function newPerson(fullName: string, token = accountant) {
  const res = await t.call('POST', '/persons', { token, body: { fullName, phone: '0100 123 4567' } });
  expect(res.status).toBe(201);
  return res.body as { id: string; phone: string };
}

async function newApartment(apartmentNumber: string, personId?: string, validFrom = '2026-01-01') {
  const res = await t.call('POST', '/apartments', {
    token: accountant,
    body: {
      apartmentNumber,
      floorNumber: 1,
      ...(personId ? { initialAssignment: { personId, validFrom } } : {}),
    },
  });
  expect(res.status).toBe(201);
  return res.body as { id: string; sortOrder: number; currentAssignment: { personId: string } | null };
}

async function auditFor(entityId: string) {
  return t.db.selectFrom('audit_logs').selectAll().where('entity_id', '=', entityId).orderBy('created_at').execute();
}

describe('RBAC', () => {
  it('lets VIEWER read but not write', async () => {
    expect((await t.call('GET', '/persons', { token: viewer })).status).toBe(200);
    expect((await t.call('POST', '/persons', { token: viewer, body: { fullName: 'X' } })).status).toBe(403);
    expect((await t.call('POST', '/apartments', { token: viewer, body: { apartmentNumber: '9', floorNumber: 1 } })).status).toBe(403);
  });

  it('lets only ADMIN edit the building', async () => {
    expect((await t.call('PATCH', '/building', { token: accountant, body: { name: 'Z' } })).status).toBe(403);
    const ok = await t.call('PATCH', '/building', { token: admin, body: { floorsCount: 6 } });
    expect(ok.status).toBe(200);
    expect(ok.body.floorsCount).toBe(6);
  });
});

describe('persons', () => {
  it('creates a person, normalises the phone and writes an audit row in the same transaction', async () => {
    const p = await newPerson('أحمد علي');
    expect(p.phone).toBe('01001234567');
    const audit = await auditFor(p.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.action).toBe('CREATE');
    expect(audit[0]!.new_values).toMatchObject({ fullName: 'أحمد علي' });
  });

  it('validates input', async () => {
    const res = await t.call('POST', '/persons', { token: accountant, body: { fullName: '   ', phone: 'abc' } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.details.map((d: { path: string }) => d.path)).toEqual(expect.arrayContaining(['fullName', 'phone']));
  });

  it('records only changed fields on update', async () => {
    const p = await newPerson('محمد');
    const res = await t.call('PATCH', `/persons/${p.id}`, { token: accountant, body: { fullName: 'محمد حسن', phone: '01001234567' } });
    expect(res.status).toBe(200);
    const audit = await auditFor(p.id);
    expect(audit.at(-1)!.action).toBe('UPDATE');
    expect(audit.at(-1)!.old_values).toEqual({ full_name: 'محمد' });
    expect(audit.at(-1)!.new_values).toEqual({ full_name: 'محمد حسن' });
  });

  it('does not create duplicates on a repeated submission (Idempotency-Key)', async () => {
    const key = 'person-create-key-001';
    const body = { fullName: 'محمود' };
    const a = await t.call('POST', '/persons', { token: accountant, body, headers: { 'Idempotency-Key': key } });
    const b = await t.call('POST', '/persons', { token: accountant, body, headers: { 'Idempotency-Key': key } });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body.id).toBe(a.body.id);
    const count = await t.db.selectFrom('persons').select((eb) => eb.fn.countAll().as('n')).where('full_name', '=', 'محمود').executeTakeFirstOrThrow();
    expect(Number(count.n)).toBe(1);

    const reused = await t.call('POST', '/persons', { token: accountant, body: { fullName: 'غيره' }, headers: { 'Idempotency-Key': key } });
    expect(reused.status).toBe(422);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('returns 404 for unknown ids and 400 for malformed ids', async () => {
    expect((await t.call('GET', '/persons/00000000-0000-0000-0000-000000000000', { token: viewer })).status).toBe(404);
    expect((await t.call('GET', '/persons/not-a-uuid', { token: viewer })).status).toBe(400);
  });
});

describe('apartments and assignments', () => {
  it('creates an apartment with its responsible person and a numeric sort order', async () => {
    const p = await newPerson('ساكن 1');
    const a = await newApartment('12B', p.id);
    expect(a.sortOrder).toBe(12);
    expect(a.currentAssignment?.personId).toBe(p.id);

    const list = await t.call('GET', `/persons/${p.id}`, { token: viewer });
    expect(list.body.currentApartments.map((x: { apartmentNumber: string }) => x.apartmentNumber)).toEqual(['12B']);
  });

  it('rejects duplicate apartment numbers', async () => {
    await newApartment('20');
    const res = await t.call('POST', '/apartments', { token: accountant, body: { apartmentNumber: '20', floorNumber: 2 } });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('APARTMENT_NUMBER_TAKEN');
  });

  it('lets one person be responsible for several apartments', async () => {
    const p = await newPerson('صاحب شقتين');
    await newApartment('31', p.id);
    await newApartment('32', p.id);
    const res = await t.call('GET', `/persons/${p.id}`, { token: viewer });
    expect(res.body.currentApartments).toHaveLength(2);
  });

  it('rejects a second overlapping assignment (EXCLUDE constraint)', async () => {
    const p1 = await newPerson('الأول');
    const p2 = await newPerson('الثاني');
    const a = await newApartment('40', p1.id, '2026-01-01');
    const res = await t.call('POST', `/apartments/${a.id}/assignments`, {
      token: accountant,
      body: { personId: p2.id, validFrom: '2026-03-01' },
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ASSIGNMENT_OVERLAP');

    // Also enforced at the database level, regardless of the API
    await expect(
      sql`INSERT INTO apartment_assignments (apartment_id, person_id, valid_from, valid_to)
          VALUES (${a.id}, ${p2.id}, '2025-06-01', '2026-01-01')`.execute(t.db),
    ).rejects.toThrow();
  });

  it('changes the responsible person atomically and preserves history', async () => {
    const oldP = await newPerson('القديم');
    const newP = await newPerson('الجديد');
    const a = await newApartment('50', oldP.id, '2026-01-01');

    const res = await t.call('POST', `/apartments/${a.id}/assignments/change`, {
      token: accountant,
      body: { personId: newP.id, effectiveFrom: '2026-06-01', reason: 'بيع الشقة' },
    });
    expect(res.status).toBe(200);
    expect(res.body.currentAssignment.personId).toBe(newP.id);
    expect(res.body.assignments).toHaveLength(2);
    const [latest, previous] = res.body.assignments;
    expect(latest).toMatchObject({ personId: newP.id, validFrom: '2026-06-01', validTo: null });
    expect(previous).toMatchObject({ personId: oldP.id, validFrom: '2026-01-01', validTo: '2026-05-31' });

    const audit = await t.db.selectFrom('audit_logs').selectAll().where('entity_type', '=', 'apartment_assignment').where('reason', '=', 'بيع الشقة').execute();
    expect(audit).toHaveLength(2);
  });

  it('rejects a change effective on or before the current start date', async () => {
    const p1 = await newPerson('أ');
    const p2 = await newPerson('ب');
    const a = await newApartment('60', p1.id, '2026-03-01');
    const res = await t.call('POST', `/apartments/${a.id}/assignments/change`, {
      token: accountant,
      body: { personId: p2.id, effectiveFrom: '2026-03-01', reason: 'خطأ' },
    });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('ASSIGNMENT_INVALID_DATES');
    // Nothing changed
    const detail = await t.call('GET', `/apartments/${a.id}`, { token: viewer });
    expect(detail.body.assignments).toHaveLength(1);
    expect(detail.body.assignments[0].validTo).toBeNull();
  });

  it('rejects ending an assignment before it started', async () => {
    const p = await newPerson('ج');
    const a = await newApartment('70', p.id, '2026-03-01');
    const res = await t.call('POST', `/apartments/${a.id}/assignments/end`, {
      token: accountant,
      body: { validTo: '2026-02-01', reason: 'اختبار' },
    });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('ASSIGNMENT_INVALID_DATES');
  });

  it('does not deactivate a person who is still responsible for an apartment', async () => {
    const p = await newPerson('د');
    const a = await newApartment('80', p.id, '2026-01-01');
    const blocked = await t.call('POST', `/persons/${p.id}/status`, { token: accountant, body: { status: 'INACTIVE', reason: 'سافر' } });
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe('PERSON_HAS_OPEN_ASSIGNMENTS');

    await t.call('POST', `/apartments/${a.id}/assignments/end`, { token: accountant, body: { validTo: '2026-02-28', reason: 'ترك الشقة' } });
    const ok = await t.call('POST', `/persons/${p.id}/status`, { token: accountant, body: { status: 'INACTIVE', reason: 'سافر' } });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('INACTIVE');

    // An inactive person cannot receive a new assignment
    const assign = await t.call('POST', `/apartments/${a.id}/assignments`, { token: accountant, body: { personId: p.id, validFrom: '2026-04-01' } });
    expect(assign.status).toBe(422);
    expect(assign.body.code).toBe('PERSON_INACTIVE');
  });

  it('shows a vacant apartment with no current responsible person', async () => {
    const p = await newPerson('هـ');
    const a = await newApartment('90', p.id, '2026-01-01');
    await t.call('POST', `/apartments/${a.id}/assignments/end`, { token: accountant, body: { validTo: '2026-03-31', reason: 'فاضية' } });
    const detail = await t.call('GET', `/apartments/${a.id}`, { token: viewer });
    expect(detail.body.currentAssignment).toBeNull();
    expect(detail.body.assignments).toHaveLength(1);
  });
});

describe('database guards (after setup is completed)', () => {
  beforeAll(async () => {
    const res = await t.call('POST', '/setup/complete', { token: admin });
    expect(res.status).toBe(200);
  });

  it('makes audit_logs append-only', async () => {
    await expect(sql`UPDATE audit_logs SET reason = 'x'`.execute(t.db)).rejects.toThrow(/append-only/);
    await expect(sql`DELETE FROM audit_logs`.execute(t.db)).rejects.toThrow(/append-only/);
  });

  it('never deletes assignments and only allows changing valid_to', async () => {
    const row = await t.db.selectFrom('apartment_assignments').select(['id']).executeTakeFirstOrThrow();
    await expect(sql`DELETE FROM apartment_assignments WHERE id = ${row.id}`.execute(t.db)).rejects.toThrow(/cannot be deleted/);
    await expect(
      sql`UPDATE apartment_assignments SET valid_from = '2020-01-01' WHERE id = ${row.id}`.execute(t.db),
    ).rejects.toThrow(/only valid_to/);
  });
});
