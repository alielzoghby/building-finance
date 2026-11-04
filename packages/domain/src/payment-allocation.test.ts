import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Money } from './money';
import {
  classifyDue,
  PaymentAllocationError,
  planAutoAllocation,
  planManualAllocation,
  planReallocation,
  type OutstandingMonth,
} from './payment-allocation';

const m = (s: string) => Money.parse(s);
const month = (id: string, year: number, mo: number, remaining: string, isOpening = false): OutstandingMonth => ({
  monthId: id, year, month: mo, remaining: m(remaining), isOpening,
});
const MARCH = { year: 2026, month: 3 };

describe('classifyDue', () => {
  it('compares the due month with the received month', () => {
    expect(classifyDue({ year: 2026, month: 1 }, MARCH)).toBe('ARREARS');
    expect(classifyDue({ year: 2026, month: 3 }, MARCH)).toBe('CURRENT');
    expect(classifyDue({ year: 2026, month: 4 }, MARCH)).toBe('ADVANCE');
    expect(classifyDue({ year: 2025, month: 12 }, { year: 2026, month: 1 })).toBe('ARREARS');
    expect(classifyDue({ year: 2027, month: 1, isOpening: true }, MARCH)).toBe('ARREARS');
  });
});

describe('planAutoAllocation', () => {
  const ahmed = [month('jan', 2026, 1, '300'), month('feb', 2026, 2, '400'), month('mar', 2026, 3, '350')];

  it('Scenario A: 500 → January 300, February 200, all arrears (received in March) → Reserve', () => {
    const p = planAutoAllocation(m('500'), ahmed, MARCH);
    expect(p.allocations).toEqual([
      { monthId: 'jan', amount: m('300'), classification: 'ARREARS' },
      { monthId: 'feb', amount: m('200'), classification: 'ARREARS' },
    ]);
    expect(p.extra).toBe(0);
    expect(p.ledger).toEqual([{ cls: 'ARREARS', amount: m('500') }]);
  });

  it('Scenario B: owes 500, pays 700 → 200 extra contribution to Reserve', () => {
    const p = planAutoAllocation(m('700'), [month('mar', 2026, 3, '500')], MARCH);
    expect(p.allocations).toEqual([{ monthId: 'mar', amount: m('500'), classification: 'CURRENT' }]);
    expect(p.extra).toBe(m('200'));
    expect(p.ledger).toEqual([
      { cls: 'CURRENT', amount: m('500') },
      { cls: 'EXTRA', amount: m('200') },
    ]);
    expect(p.extraWhileOutstanding).toBe(false);
  });

  it('pays the opening balance first, and a prepaid future month is ADVANCE', () => {
    const p = planAutoAllocation(
      m('1000'),
      [month('apr', 2026, 4, '100'), month('mar', 2026, 3, '200'), month('open', 2025, 12, '600', true)],
      MARCH,
    );
    expect(p.allocations.map((a) => [a.monthId, Money.toDecimalString(a.amount), a.classification])).toEqual([
      ['open', '600.00', 'ARREARS'],
      ['mar', '200.00', 'CURRENT'],
      ['apr', '100.00', 'ADVANCE'],
    ]);
    expect(p.extra).toBe(m('100'));
  });

  it('property: allocations + extra = total; never above any remaining', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 100_000 }), { maxLength: 8 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (remainings, total) => {
          const months = remainings.map((r, i) => month(`m${i}`, 2026, i + 1, Money.toDecimalString(Money.fromMinor(r))));
          const p = planAutoAllocation(Money.fromMinor(total), months, { year: 2026, month: 6 });
          expect(Money.add(Money.sum(p.allocations.map((a) => a.amount)), p.extra)).toBe(total);
          expect(Money.sum(p.ledger.map((l) => l.amount))).toBe(total);
          for (const a of p.allocations) expect(a.amount).toBeLessThanOrEqual(months.find((x) => x.monthId === a.monthId)!.remaining);
        },
      ),
    );
  });
});

describe('planManualAllocation', () => {
  const months = [month('jan', 2026, 1, '300'), month('mar', 2026, 3, '350')];

  it('allocates as chosen; the rest is extra and flagged when dues remain', () => {
    const p = planManualAllocation(m('500'), months, [{ monthId: 'mar', amount: m('350') }], MARCH);
    expect(p.allocations).toEqual([{ monthId: 'mar', amount: m('350'), classification: 'CURRENT' }]);
    expect(p.extra).toBe(m('150'));
    expect(p.extraWhileOutstanding).toBe(true); // January still owes 300
  });

  it('rejects more than the remaining of a month, or more than the payment', () => {
    expect(() => planManualAllocation(m('500'), months, [{ monthId: 'jan', amount: m('301') }], MARCH)).toThrow(
      expect.objectContaining({ code: 'EXCEEDS_REMAINING' }),
    );
    expect(() =>
      planManualAllocation(m('400'), months, [{ monthId: 'jan', amount: m('300') }, { monthId: 'mar', amount: m('200') }], MARCH),
    ).toThrow(expect.objectContaining({ code: 'EXCEEDS_PAYMENT' }));
    expect(() => planManualAllocation(m('10'), months, [{ monthId: 'x', amount: m('5') }], MARCH)).toThrow(PaymentAllocationError);
  });
});

describe('planReallocation', () => {
  it('Scenario J: March due drops 400 → 300 → 100 moves to January (arrears)', () => {
    const plan = planReallocation([
      { monthId: 'jan', year: 2026, month: 1, due: m('200'), allocations: [] },
      {
        monthId: 'mar', year: 2026, month: 3, due: m('300'),
        allocations: [{ allocationId: 'a1', paymentId: 'p1', received: MARCH, paymentSeq: 1, amount: m('400') }],
      },
    ]);
    expect(plan.reduce).toEqual([{ allocationId: 'a1', paymentId: 'p1', monthId: 'mar', keep: m('300') }]);
    expect(plan.moves).toEqual([
      { paymentId: 'p1', fromMonthId: 'mar', fromClass: 'CURRENT', toMonthId: 'jan', toClass: 'ARREARS', amount: m('100') },
    ]);
  });

  it('turns what cannot be placed into extra contribution, taking from the newest payment first', () => {
    const plan = planReallocation([
      {
        monthId: 'mar', year: 2026, month: 3, due: m('0'),
        allocations: [
          { allocationId: 'old', paymentId: 'p1', received: MARCH, paymentSeq: 1, amount: m('100') },
          { allocationId: 'new', paymentId: 'p2', received: MARCH, paymentSeq: 2, amount: m('50') },
        ],
      },
    ]);
    expect(plan.reduce.map((r) => [r.allocationId, r.keep])).toEqual([['new', 0], ['old', 0]]);
    expect(plan.moves.map((x) => [x.paymentId, x.toClass, x.amount])).toEqual([
      ['p2', 'EXTRA', m('50')],
      ['p1', 'EXTRA', m('100')],
    ]);
  });

  it('does nothing when no month is over-paid', () => {
    expect(
      planReallocation([
        { monthId: 'jan', year: 2026, month: 1, due: m('100'), allocations: [{ allocationId: 'a', paymentId: 'p', received: MARCH, paymentSeq: 1, amount: m('100') }] },
      ]),
    ).toEqual({ reduce: [], moves: [] });
  });
});
