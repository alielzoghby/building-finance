import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { AllocationError, allocateExpense, type AllocationParticipant } from './allocation';
import { Money } from './money';

const m = (s: string) => Money.parse(s);

function apt(n: number) {
  return { apartmentId: `apt-${String(n).padStart(3, '0')}`, apartmentNumber: String(n), sortOrder: n };
}

// Scenario D (USER_FLOWS §13): Ahmed 2, Mohamed 1, Mahmoud 3 apartments
const scenarioD: AllocationParticipant[] = [
  { personId: 'ahmed', apartments: [apt(1), apt(2)] },
  { personId: 'mohamed', apartments: [apt(3)] },
  { personId: 'mahmoud', apartments: [apt(4), apt(5), apt(6)] },
];

describe('EQUAL_PER_APARTMENT', () => {
  it('Scenario D: 1,200 over 6 apartments', () => {
    const r = allocateExpense({ method: 'EQUAL_PER_APARTMENT', totalAmount: m('1200'), participants: scenarioD });
    expect(r.total).toBe(m('1200'));
    expect(r.persons).toEqual([
      { personId: 'ahmed', apartmentCount: 2, amount: m('400') },
      { personId: 'mohamed', apartmentCount: 1, amount: m('200') },
      { personId: 'mahmoud', apartmentCount: 3, amount: m('600') },
    ]);
    expect(r.apartments.every((a) => a.amount === m('200') && a.unitRate === null)).toBe(true);
  });

  it('Scenario H: 1,000 over 3 apartments → 333.34 + 333.33 + 333.33 by apartment order', () => {
    const r = allocateExpense({
      method: 'EQUAL_PER_APARTMENT',
      totalAmount: m('1000'),
      // deliberately out of order
      participants: [
        { personId: 'c', apartments: [apt(3)] },
        { personId: 'a', apartments: [apt(1)] },
        { personId: 'b', apartments: [apt(2)] },
      ],
    });
    expect(r.apartments.map((a) => [a.apartmentNumber, Money.toDecimalString(a.amount)])).toEqual([
      ['1', '333.34'],
      ['2', '333.33'],
      ['3', '333.33'],
    ]);
    expect(r.total).toBe(m('1000'));
  });

  it('gives the leftover piastres to the first apartments by sort order', () => {
    // 100.05 / 3 = 33.35 each exactly; 100.07 / 3 → 33.36, 33.36, 33.35
    const r = allocateExpense({
      method: 'EQUAL_PER_APARTMENT',
      totalAmount: m('100.07'),
      participants: [{ personId: 'p', apartments: [apt(9), apt(2), apt(5)] }],
    });
    expect(r.apartments.map((a) => [a.apartmentNumber, a.amount])).toEqual([
      ['2', 3336],
      ['5', 3336],
      ['9', 3335],
    ]);
  });

  it('handles totals smaller than the apartment count (some get 0.00)', () => {
    const r = allocateExpense({
      method: 'EQUAL_PER_APARTMENT',
      totalAmount: m('0.02'),
      participants: [{ personId: 'p', apartments: [apt(1), apt(2), apt(3)] }],
    });
    expect(r.apartments.map((a) => a.amount)).toEqual([1, 1, 0]);
  });

  it('rejects zero or negative totals', () => {
    expect(() =>
      allocateExpense({ method: 'EQUAL_PER_APARTMENT', totalAmount: m('0'), participants: scenarioD }),
    ).toThrow(AllocationError);
  });
});

describe('PER_APARTMENT_RATE', () => {
  it('total = rate × participating apartments', () => {
    const r = allocateExpense({ method: 'PER_APARTMENT_RATE', uniformRate: m('150'), participants: scenarioD });
    expect(r.total).toBe(m('900'));
    expect(r.persons.map((p) => p.amount)).toEqual([m('300'), m('150'), m('450')]);
    expect(r.apartments.every((a) => a.unitRate === m('150'))).toBe(true);
  });

  it('a person with three apartments pays three shares (acceptance test 3)', () => {
    const r = allocateExpense({ method: 'PER_APARTMENT_RATE', uniformRate: m('100'), participants: scenarioD });
    expect(r.persons.find((p) => p.personId === 'mahmoud')!.amount).toBe(m('300'));
  });
});

describe('CUSTOM_PER_APARTMENT', () => {
  it('uses a different rate per apartment and sums them', () => {
    const rates = new Map([
      ['apt-001', m('100')],
      ['apt-002', m('250.50')],
      ['apt-003', m('0')],
    ]);
    const r = allocateExpense({
      method: 'CUSTOM_PER_APARTMENT',
      apartmentRates: rates,
      participants: [
        { personId: 'a', apartments: [apt(1), apt(2)] },
        { personId: 'b', apartments: [apt(3)] },
      ],
    });
    expect(r.total).toBe(m('350.50'));
    expect(r.persons).toEqual([
      { personId: 'a', apartmentCount: 2, amount: m('350.50') },
      { personId: 'b', apartmentCount: 1, amount: m('0') },
    ]);
  });

  it('rejects missing rates and lists the apartments', () => {
    try {
      allocateExpense({
        method: 'CUSTOM_PER_APARTMENT',
        apartmentRates: new Map([['apt-001', m('100')]]),
        participants: [{ personId: 'a', apartments: [apt(1), apt(2)] }],
      });
      expect.fail('should throw');
    } catch (e) {
      expect(e).toBeInstanceOf(AllocationError);
      expect((e as AllocationError).code).toBe('MISSING_APARTMENT_RATES');
      expect((e as AllocationError).details).toEqual({ apartmentIds: ['apt-002'] });
    }
  });

  it('rejects an all-zero total', () => {
    expect(() =>
      allocateExpense({
        method: 'CUSTOM_PER_APARTMENT',
        apartmentRates: new Map([['apt-001', m('0')]]),
        participants: [{ personId: 'a', apartments: [apt(1)] }],
      }),
    ).toThrow(/greater than zero/);
  });
});

describe('participation rules', () => {
  it('rejects no participants (BRD §4.3)', () => {
    expect(() => allocateExpense({ method: 'EQUAL_PER_APARTMENT', totalAmount: m('10'), participants: [] })).toThrow(
      expect.objectContaining({ code: 'NO_PARTICIPANTS' }),
    );
  });

  it('rejects participants with no apartments at all', () => {
    expect(() =>
      allocateExpense({
        method: 'EQUAL_PER_APARTMENT',
        totalAmount: m('10'),
        participants: [{ personId: 'a', apartments: [] }],
      }),
    ).toThrow(expect.objectContaining({ code: 'NO_PARTICIPATING_APARTMENTS' }));
  });

  it('keeps a participant without apartments in the snapshot with zero', () => {
    const r = allocateExpense({
      method: 'EQUAL_PER_APARTMENT',
      totalAmount: m('10'),
      participants: [
        { personId: 'a', apartments: [apt(1)] },
        { personId: 'b', apartments: [] },
      ],
    });
    expect(r.persons).toEqual([
      { personId: 'a', apartmentCount: 1, amount: m('10') },
      { personId: 'b', apartmentCount: 0, amount: 0 },
    ]);
  });

  it('excluded persons get no allocation (acceptance test 4)', () => {
    const r = allocateExpense({ method: 'EQUAL_PER_APARTMENT', totalAmount: m('300'), participants: scenarioD.slice(0, 2) });
    expect(r.apartments.some((a) => a.personId === 'mahmoud')).toBe(false);
    expect(r.total).toBe(m('300'));
  });

  it('rejects duplicate persons and apartments', () => {
    expect(() =>
      allocateExpense({
        method: 'EQUAL_PER_APARTMENT',
        totalAmount: m('10'),
        participants: [
          { personId: 'a', apartments: [apt(1)] },
          { personId: 'a', apartments: [apt(2)] },
        ],
      }),
    ).toThrow(expect.objectContaining({ code: 'DUPLICATE_PARTICIPANT' }));
    expect(() =>
      allocateExpense({
        method: 'EQUAL_PER_APARTMENT',
        totalAmount: m('10'),
        participants: [
          { personId: 'a', apartments: [apt(1)] },
          { personId: 'b', apartments: [apt(1)] },
        ],
      }),
    ).toThrow(expect.objectContaining({ code: 'DUPLICATE_APARTMENT' }));
  });
});

// ---------- Property-based tests ----------

const participantsArb = fc
  .array(fc.integer({ min: 0, max: 6 }), { minLength: 1, maxLength: 12 })
  .map((counts) => {
    let next = 1;
    return counts.map((c, i) => ({
      personId: `p${i}`,
      apartments: Array.from({ length: c }, () => apt(next++)),
    }));
  })
  .filter((ps) => ps.some((p) => p.apartments.length > 0));

describe('properties', () => {
  it('EQUAL: allocations always sum exactly to the total and differ by at most 1 piastre', () => {
    fc.assert(
      fc.property(participantsArb, fc.integer({ min: 1, max: 99_999_999_99 }), (participants, total) => {
        const r = allocateExpense({ method: 'EQUAL_PER_APARTMENT', totalAmount: Money.fromMinor(total), participants });
        const amounts = r.apartments.map((a) => a.amount);
        expect(Money.sum(amounts)).toBe(total);
        expect(r.total).toBe(total);
        expect(Math.max(...amounts) - Math.min(...amounts)).toBeLessThanOrEqual(1);
        expect(Money.sum(r.persons.map((p) => p.amount))).toBe(total);
        // larger shares come first in apartment order
        for (let i = 1; i < amounts.length; i++) expect(amounts[i]!).toBeLessThanOrEqual(amounts[i - 1]!);
      }),
    );
  });

  it('result does not depend on the order participants are given', () => {
    fc.assert(
      fc.property(participantsArb, fc.integer({ min: 1, max: 1_000_000 }), (participants, total) => {
        const a = allocateExpense({ method: 'EQUAL_PER_APARTMENT', totalAmount: Money.fromMinor(total), participants });
        const b = allocateExpense({
          method: 'EQUAL_PER_APARTMENT',
          totalAmount: Money.fromMinor(total),
          participants: [...participants].reverse(),
        });
        expect(b.apartments).toEqual(a.apartments);
      }),
    );
  });

  it('PER_APARTMENT_RATE: each person pays rate × apartment count', () => {
    fc.assert(
      fc.property(participantsArb, fc.integer({ min: 1, max: 1_000_000 }), (participants, rate) => {
        const r = allocateExpense({ method: 'PER_APARTMENT_RATE', uniformRate: Money.fromMinor(rate), participants });
        for (const p of r.persons) expect(p.amount).toBe(rate * p.apartmentCount);
        expect(r.total).toBe(rate * r.apartments.length);
      }),
    );
  });
});
