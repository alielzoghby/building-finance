import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, bootstrapBuilding, createTestContext, createUser, login, type TestContext } from './helpers';

let t: TestContext;
let admin: string;
let acc: string;
const P: Record<string, string> = {};
const M: Record<string, string> = {}; // 'jan' | 'feb' | 'mar' | 'apr' → month id
const E: Record<string, string> = {}; // expense ids
let keySeq = 0;
const key = () => `test-key-${++keySeq}-${Date.now()}`;

async function ok<T = any>(p: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const res = await p;
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}
const call = (method: string, path: string, body?: unknown, token = acc, headers?: Record<string, string>) =>
  t.call(method, path, { token, body, headers });
const pay = (body: Record<string, unknown>, token = acc) => call('POST', '/payments', { method: 'CASH', mode: 'AUTO', ...body }, token, { 'Idempotency-Key': key() });

async function balances() {
  const tr = await ok(call('GET', '/treasury'));
  return Object.fromEntries(tr.accounts.map((a: any) => [a.accountType, a.balance])) as { OPERATING: string; RESERVE: string };
}
async function dues(personId: string) {
  const s = await ok(call('GET', `/persons/${personId}/statement`));
  return Object.fromEntries(s.months.map((x: any) => [`${x.year}-${x.month}`, [x.totalDue, x.paidAmount, x.remainingAmount]]));
}
async function expense(monthKey: string, name: string, personId: string, rate: string) {
  const e = await ok(
    call('POST', '/expenses', {
      monthId: M[monthKey], expenseDate: '2026-01-01', name, allocationMethod: 'PER_APARTMENT_RATE', uniformRate: rate, participantPersonIds: [personId],
    }),
    201,
  );
  await ok(call('POST', `/expenses/${e.id}/approve`, {}));
  return e.id as string;
}

beforeAll(async () => {
  t = await createTestContext();
  await bootstrapBuilding(t); // start 2026-01
  admin = (await login(t, ADMIN.email, ADMIN.password)).accessToken;
  acc = (await createUser(t, admin, 'ACCOUNTANT', 'acc@example.com')).token;
  for (const [name, apt] of [['ahmed', '1'], ['mohamed', '2'], ['rania', '3'], ['supplierUser', '4']] as const) {
    P[name] = (await ok(call('POST', '/persons', { fullName: name }), 201)).id;
    await ok(call('POST', '/apartments', { apartmentNumber: apt, floorNumber: 1, initialAssignment: { personId: P[name], validFrom: '2026-01-01' } }), 201);
  }
  for (const [k, month] of [['jan', 1], ['feb', 2], ['mar', 3], ['apr', 4]] as const) {
    M[k] = (await ok(call('POST', '/months', { year: 2026, month }), 201)).id;
  }
  // Scenario A dues for Ahmed: Jan 300, Feb 400, Mar 350
  E.ahmedJan = await expense('jan', 'يناير', P.ahmed!, '300');
  E.ahmedFeb = await expense('feb', 'فبراير', P.ahmed!, '400');
  E.ahmedMar = await expense('mar', 'مارس', P.ahmed!, '350');
  E.mohamedJan = await expense('jan', 'يناير', P.mohamed!, '400');
});
afterAll(async () => {
  await t.close();
});

describe('collections (BRD §6)', () => {
  let paymentA: string;

  it('Scenario A: 500 in March → January 300 + February 200, all to Reserve; receipt number issued', async () => {
    const preview = await ok(call('POST', '/payments/preview', { personId: P.ahmed, amount: '500', receivedDate: '2026-03-10', method: 'CASH', mode: 'AUTO' }));
    expect(preview.allocations.map((a: any) => [a.month, a.amount, a.classification])).toEqual([
      [1, '300.00', 'ARREARS'],
      [2, '200.00', 'ARREARS'],
    ]);
    expect([preview.toOperating, preview.toReserve, preview.extra]).toEqual(['0.00', '500.00', '0.00']);

    const p = await ok(pay({ personId: P.ahmed, amount: '500', receivedDate: '2026-03-10' }), 201);
    paymentA = p.id;
    expect(p.receiptNumber).toBe('RCP-2026-000001');
    expect(p.ledger).toEqual([
      { account: 'RESERVE', type: 'DUES_ARREARS', direction: 'IN', amount: '300.00' },
      { account: 'RESERVE', type: 'DUES_ARREARS', direction: 'IN', amount: '200.00' },
    ]);
    expect(await balances()).toEqual({ OPERATING: '0.00', RESERVE: '500.00' });
    expect(await dues(P.ahmed!)).toMatchObject({ '2026-1': ['300.00', '300.00', '0.00'], '2026-2': ['400.00', '200.00', '200.00'] });
  });

  it('current month → Operating; extra → Reserve (Scenario B); no credit balance', async () => {
    // Remaining: Feb 200 (arrears), Mar 350 (current in March) → pay 1000 → 450 extra
    const p = await ok(pay({ personId: P.ahmed, amount: '1000', receivedDate: '2026-03-15' }), 201);
    expect(p.extraContribution).toBe('450.00');
    expect(p.ledger.map((l: any) => [l.account, l.type, l.amount])).toEqual([
      ['RESERVE', 'DUES_ARREARS', '200.00'],
      ['OPERATING', 'DUES_CURRENT', '350.00'],
      ['RESERVE', 'EXTRA_CONTRIBUTION', '450.00'],
    ]);
    expect(await balances()).toEqual({ OPERATING: '350.00', RESERVE: '1150.00' });
    const s = await ok(call('GET', `/persons/${P.ahmed}/statement`));
    expect(s.summary.outstanding).toBe('0.00'); // never negative
    expect(s.summary.extraContributions).toBe('450.00');
    expect(s.payments.map((x: any) => x.receiptNumber)).toEqual(['RCP-2026-000002', 'RCP-2026-000001']);
  });

  it('Scenario G: a late payment in March for January goes to Reserve', async () => {
    const p = await ok(pay({ personId: P.mohamed, amount: '400', receivedDate: '2026-03-20' }), 201);
    expect(p.ledger).toEqual([{ account: 'RESERVE', type: 'DUES_ARREARS', direction: 'IN', amount: '400.00' }]);
  });

  it('a prepayment for an already-created future month is ADVANCE → Operating', async () => {
    await expense('apr', 'أبريل', P.ahmed!, '100');
    const p = await ok(pay({ personId: P.ahmed, amount: '100', receivedDate: '2026-03-25' }), 201);
    expect(p.ledger).toEqual([{ account: 'OPERATING', type: 'DUES_ADVANCE', direction: 'IN', amount: '100.00' }]);
  });

  it('manual allocation: cannot exceed a month; leaving extra while owing needs explicit confirmation', async () => {
    const mJan = await expense('jan', 'كهرباء', P.rania!, '200');
    void mJan;
    E.raniaMar = await expense('mar', 'مارس', P.rania!, '400');
    const over = await pay({ personId: P.rania, amount: '500', receivedDate: '2026-03-05', mode: 'MANUAL', allocations: [{ monthId: M.mar, amount: '401' }] });
    expect(over.status).toBe(422);
    expect(over.body.code).toBe('PAYMENT_ALLOCATION_INVALID');
    expect(over.body.details.reason).toBe('EXCEEDS_REMAINING');

    const body = { personId: P.rania, amount: '450', receivedDate: '2026-03-05', mode: 'MANUAL', allocations: [{ monthId: M.mar, amount: '400' }] };
    const unconfirmed = await pay(body);
    expect(unconfirmed.status).toBe(422);
    expect(unconfirmed.body.code).toBe('EXTRA_NOT_CONFIRMED');
    expect(unconfirmed.body.details.preview.extra).toBe('50.00');
    const p = await ok(pay({ ...body, confirmExtraWhileOutstanding: true }), 201);
    expect(p.extraContribution).toBe('50.00');
  });

  it('rejects future dates and requires an idempotency key; a repeated key records the payment once', async () => {
    const future = await pay({ personId: P.ahmed, amount: '10', receivedDate: '2099-01-01' });
    expect(future.body.code).toBe('DATE_IN_FUTURE');
    const noKey = await call('POST', '/payments', { personId: P.ahmed, amount: '10', receivedDate: '2026-03-01', method: 'CASH', mode: 'AUTO' });
    expect(noKey.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const headers = { 'Idempotency-Key': 'same-payment-key-1' };
    const body = { personId: P.mohamed, amount: '25', receivedDate: '2026-03-01', method: 'CASH', mode: 'AUTO' };
    const a = await call('POST', '/payments', body, acc, headers);
    const b = await call('POST', '/payments', body, acc, headers);
    expect(b.body.id).toBe(a.body.id);
    const n = await t.db.selectFrom('payments').select((eb) => eb.fn.countAll<string>().as('n')).where('total_amount', '=', '25.00').executeTakeFirstOrThrow();
    expect(Number(n.n)).toBe(1);
  });

  it('only ADMIN reverses a payment; dues and balances return to before', async () => {
    const before = await balances();
    expect((await call('POST', `/payments/${paymentA}/reverse`, { reason: 'اتسجل غلط' })).status).toBe(403);
    // Reserve has enough; reversal mirrors the 500 IN entries
    const r = await ok(call('POST', `/payments/${paymentA}/reverse`, { reason: 'اتسجل غلط' }, admin));
    expect(r.status).toBe('REVERSED');
    expect(r.allocations.every((a: any) => a.status === 'VOIDED')).toBe(true);
    const after = await balances();
    expect(after.OPERATING).toBe(before.OPERATING);
    expect(Number(after.RESERVE) * 100).toBe(Number(before.RESERVE) * 100 - 50000);
    expect((await dues(P.ahmed!))['2026-1']).toEqual(['300.00', '0.00', '300.00']);
    expect((await call('POST', `/payments/${paymentA}/reverse`, { reason: 'تاني' }, admin)).body.code).toBe('PAYMENT_NOT_POSTED');
  });
});

describe('treasury (BRD §7)', () => {
  it('opening balances, deposits and transfers are ADMIN only and always balanced', async () => {
    const before = await balances();
    expect((await call('PUT', '/treasury/opening/RESERVE', { amount: '3000' })).status).toBe(403);
    await ok(call('PUT', '/treasury/opening/RESERVE', { amount: '3000' }, admin));
    const afterOpening = await balances();
    expect(Number(afterOpening.RESERVE) - Number(before.RESERVE)).toBe(3000);

    await ok(call('POST', '/treasury/transfers', { from: 'RESERVE', to: 'OPERATING', amount: '500', date: '2026-03-30', description: 'تغطية عجز' }, admin, { 'Idempotency-Key': key() }), 201);
    const afterTransfer = await balances();
    expect(Number(afterTransfer.OPERATING) - Number(afterOpening.OPERATING)).toBe(500);
    expect(Number(afterOpening.RESERVE) - Number(afterTransfer.RESERVE)).toBe(500);

    const ledger = await ok<any[]>(call('GET', '/treasury/ledger'));
    const pair = ledger.filter((l) => l.type === 'TRANSFER');
    expect(pair.map((l) => [l.account, l.direction, l.amount]).sort()).toEqual([
      ['OPERATING', 'IN', '500.00'],
      ['RESERVE', 'OUT', '500.00'],
    ]);
  });

  it('a negative balance needs explicit ADMIN approval with a reason', async () => {
    const b = await balances();
    const tooMuch = (Number(b.OPERATING) + 100).toFixed(2);
    const body = { kind: 'WITHDRAWAL', account: 'OPERATING', amount: tooMuch, date: '2026-03-30', description: 'سحب' };
    const blocked = await call('POST', '/treasury/operations', body, admin, { 'Idempotency-Key': key() });
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe('OVERDRAFT_REQUIRES_APPROVAL');
    expect(blocked.body.details.after).toBe('-100.00');

    await ok(call('POST', '/treasury/operations', { ...body, approveOverdraft: true, overdraftReason: 'دفعة عاجلة للأسانسير' }, admin, { 'Idempotency-Key': key() }), 201);
    expect((await balances()).OPERATING).toBe('-100.00');
    const last = (await ok<any[]>(call('GET', '/treasury/ledger?account=OPERATING')))[0];
    expect(last).toMatchObject({ type: 'MANUAL_WITHDRAWAL', overdraft: true });
    // back to positive for the next tests
    await ok(call('POST', '/treasury/operations', { kind: 'DEPOSIT', account: 'OPERATING', amount: '2100', date: '2026-03-30', description: 'إيداع' }, admin, { 'Idempotency-Key': key() }), 201);
  });
});

describe('supplier payments (BRD §8, Scenario C)', () => {
  let elevator: string;

  it('pays part of an expense from Operating; the rest stays a supplier obligation', async () => {
    elevator = await expense('mar', 'صيانة الأسانسير', P.supplierUser!, '1000');
    const r = await ok(
      call('POST', `/expenses/${elevator}/payments`, { sources: [{ account: 'OPERATING', amount: '600' }], paidDate: '2026-03-28', method: 'CASH' }, acc, { 'Idempotency-Key': key() }),
      201,
    );
    expect([r.paidAmount, r.remainingToSupplier, r.paymentStatus]).toEqual(['600.00', '400.00', 'PARTIAL']);
  });

  it('spending above the budget needs explicit confirmation; the rest can be split between accounts', async () => {
    const over = await call('POST', `/expenses/${elevator}/payments`, { sources: [{ account: 'OPERATING', amount: '401' }], paidDate: '2026-03-28', method: 'CASH' }, acc, { 'Idempotency-Key': key() });
    expect(over.body.code).toBe('OVER_BUDGET_NOT_CONFIRMED');
    expect(over.body.details.over).toBe('1.00');
    const r = await ok(
      call('POST', `/expenses/${elevator}/payments`, { sources: [{ account: 'OPERATING', amount: '200' }, { account: 'RESERVE', amount: '200' }], paidDate: '2026-03-29', method: 'BANK' }, acc, { 'Idempotency-Key': key() }),
      201,
    );
    expect(r.paymentStatus).toBe('PAID');
    expect(r.payments[1].sources.map((s: any) => [s.account, s.amount]).sort()).toEqual([['OPERATING', '200.00'], ['RESERVE', '200.00']]);
  });

  it('an expense with spending cannot be reversed; lowering its budget below the spending shows as over-budget', async () => {
    const rev = await call('POST', `/expenses/${elevator}/reverse`, { reason: 'تجربة' }, admin);
    expect(rev.body.code).toBe('EXPENSE_HAS_PAYMENTS');
    await ok(
      call('PUT', `/expenses/${elevator}`, {
        name: 'صيانة الأسانسير', expenseDate: '2026-03-01', allocationMethod: 'PER_APARTMENT_RATE', uniformRate: '900', participantPersonIds: [P.supplierUser], reason: 'خصم',
      }),
    );
    const r = await ok(call('GET', `/expenses/${elevator}/payments`));
    expect([r.totalAmount, r.paidAmount, r.remainingToSupplier, r.overBudget, r.paymentStatus]).toEqual(['900.00', '1000.00', '0.00', '100.00', 'PAID']);
  });

  it('ADMIN reverses a supplier payment; the money returns and the status updates', async () => {
    const list = await ok(call('GET', `/expenses/${elevator}/payments`));
    const before = await balances();
    await ok(call('POST', `/expense-payments/${list.payments[1].id}/reverse`, { reason: 'اتدفعت غلط' }, admin), 204);
    const after = await ok(call('GET', `/expenses/${elevator}/payments`));
    expect([after.paidAmount, after.paymentStatus, after.overBudget]).toEqual(['600.00', 'PARTIAL', '0.00']);
    const b = await balances();
    expect(Number(b.OPERATING) - Number(before.OPERATING)).toBe(200);
    expect(Number(b.RESERVE) - Number(before.RESERVE)).toBe(200);
  });
});

describe('re-allocation when a due decreases (BRD v1.1 §5, Scenario J)', () => {
  it('dry-run shows the move without saving; the real edit moves 100 from March to January and transfers it to Reserve', async () => {
    // Rania: Jan 200 unpaid; Mar 400 fully paid in March (current → Operating)
    const body = {
      name: 'مارس', expenseDate: '2026-03-01', allocationMethod: 'PER_APARTMENT_RATE', uniformRate: '300', participantPersonIds: [P.rania], reason: 'الفاتورة أقل',
    };
    const before = await balances();
    const dry = await ok(call('PUT', `/expenses/${E.raniaMar}?dryRun=1`, body));
    expect(dry.dryRun).toBe(true);
    expect(dry.reallocations[0].moves.map((m: any) => [m.from.month, m.to?.month ?? null, m.amount])).toEqual([[3, 1, '100.00']]);
    expect((await ok(call('GET', `/expenses/${E.raniaMar}`))).totalAmount).toBe('400.00'); // nothing saved
    expect(await balances()).toEqual(before);

    await ok(call('PUT', `/expenses/${E.raniaMar}`, body));
    expect(await dues(P.rania!)).toMatchObject({ '2026-1': ['200.00', '100.00', '100.00'], '2026-3': ['300.00', '300.00', '0.00'] });
    const after = await balances();
    expect(Number(before.OPERATING) - Number(after.OPERATING)).toBe(100);
    expect(Number(after.RESERVE) - Number(before.RESERVE)).toBe(100);
  });

  it('reversing the expense moves what fits to January and the rest becomes extra contribution', async () => {
    await ok(call('POST', `/expenses/${E.raniaMar}/reverse`, { reason: 'اتلغى' }, admin));
    expect((await dues(P.rania!))['2026-1']).toEqual(['200.00', '200.00', '0.00']);
    const s = await ok(call('GET', `/persons/${P.rania}/statement`));
    expect(s.summary.outstanding).toBe('0.00');
    // 50 (manual extra) + 200 (cannot be placed anywhere)
    expect(s.summary.extraContributions).toBe('250.00');
  });
});

describe('ledger integrity (DB)', () => {
  it('ledger rows, payments and allocations can never be edited or deleted', async () => {
    await expect(sql`UPDATE treasury_transactions SET amount = 1`.execute(t.db)).rejects.toThrow(/append-only/);
    await expect(sql`DELETE FROM treasury_transactions`.execute(t.db)).rejects.toThrow(/append-only/);
    await expect(sql`DELETE FROM payments`.execute(t.db)).rejects.toThrow(/cannot be deleted/);
    await expect(sql`UPDATE payments SET total_amount = 1`.execute(t.db)).rejects.toThrow(/cannot change/);
    await expect(sql`DELETE FROM payment_allocations`.execute(t.db)).rejects.toThrow(/cannot be deleted/);
  });

  it('a transfer must be a matched OUT/IN pair (checked at commit)', async () => {
    const acct = await t.db.selectFrom('financial_accounts').select('id').where('account_type', '=', 'RESERVE').executeTakeFirstOrThrow();
    await expect(
      t.db.transaction().execute(async (trx) => {
        await sql`INSERT INTO treasury_transactions (account_id, transaction_type, direction, amount, source_type, transfer_group_id, description, occurred_at)
                  VALUES (${acct.id}, 'TRANSFER', 'OUT', 10, 'TRANSFER', gen_random_uuid(), 'نصف تحويل', now())`.execute(trx);
      }),
    ).rejects.toThrow(/one OUT and one IN/);
  });

  it('balances always equal SUM(IN) − SUM(OUT) of the ledger', async () => {
    const rows = await sql<{ account_type: string; net: string }>`
      SELECT a.account_type, SUM(CASE WHEN t.direction = 'IN' THEN t.amount ELSE -t.amount END)::NUMERIC(12,2) AS net
        FROM treasury_transactions t JOIN financial_accounts a ON a.id = t.account_id GROUP BY a.account_type`.execute(t.db);
    const b = await balances();
    for (const r of rows.rows) expect(b[r.account_type as 'OPERATING']).toBe(r.net);
  });
});
