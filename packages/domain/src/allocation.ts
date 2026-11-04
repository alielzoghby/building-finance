/**
 * Expense allocation engine (BRD v1.1 §4.3, DATABASE_SCHEMA v1.1 expense_allocations).
 *
 * Pure function: given the participating persons and the apartments each one is responsible for
 * on day 1 of the month, it returns one allocation per apartment, plus per-person totals.
 *
 * Invariants (covered by property tests):
 *  - sum(apartment amounts) === total, exactly, in piastres
 *  - EQUAL: amounts differ by at most 1 piastre; extra piastres go to the first apartments
 *    in (sortOrder, apartmentNumber, apartmentId) order
 *  - deterministic: input order does not change the result
 */
import { Money } from './money';

export const AllocationMethods = ['EQUAL_PER_APARTMENT', 'PER_APARTMENT_RATE', 'CUSTOM_PER_APARTMENT'] as const;
export type AllocationMethod = (typeof AllocationMethods)[number];

export interface AllocationApartment {
  apartmentId: string;
  apartmentNumber: string;
  sortOrder: number;
}

export interface AllocationParticipant {
  personId: string;
  /** Apartments this person is responsible for on day 1 of the month (ACTIVE apartments only). */
  apartments: AllocationApartment[];
}

export type AllocationInput =
  | { method: 'EQUAL_PER_APARTMENT'; totalAmount: Money; participants: AllocationParticipant[] }
  | { method: 'PER_APARTMENT_RATE'; uniformRate: Money; participants: AllocationParticipant[] }
  | {
      method: 'CUSTOM_PER_APARTMENT';
      /** Rate per apartmentId. Every participating apartment must have a rate. */
      apartmentRates: ReadonlyMap<string, Money>;
      participants: AllocationParticipant[];
    };

export interface ApartmentAllocation {
  personId: string;
  apartmentId: string;
  apartmentNumber: string;
  /** Rate for methods 2 and 3; null for EQUAL. */
  unitRate: Money | null;
  amount: Money;
}

export interface PersonAllocation {
  personId: string;
  apartmentCount: number;
  amount: Money;
}

export interface AllocationResult {
  total: Money;
  apartments: ApartmentAllocation[];
  persons: PersonAllocation[];
}

export type AllocationErrorCode =
  | 'NO_PARTICIPANTS'
  | 'NO_PARTICIPATING_APARTMENTS'
  | 'DUPLICATE_PARTICIPANT'
  | 'DUPLICATE_APARTMENT'
  | 'INVALID_AMOUNT'
  | 'MISSING_APARTMENT_RATES'
  | 'ZERO_TOTAL';

export class AllocationError extends Error {
  constructor(
    readonly code: AllocationErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AllocationError';
  }
}

function compareApartments(a: AllocationApartment, b: AllocationApartment): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  if (a.apartmentNumber !== b.apartmentNumber) return a.apartmentNumber < b.apartmentNumber ? -1 : 1;
  return a.apartmentId < b.apartmentId ? -1 : a.apartmentId > b.apartmentId ? 1 : 0;
}

export function allocateExpense(input: AllocationInput): AllocationResult {
  if (input.participants.length === 0) {
    throw new AllocationError('NO_PARTICIPANTS', 'At least one participant is required');
  }

  // Flatten and validate: a person once, an apartment once.
  const seenPersons = new Set<string>();
  const seenApartments = new Set<string>();
  const rows: (AllocationApartment & { personId: string })[] = [];
  for (const p of input.participants) {
    if (seenPersons.has(p.personId)) {
      throw new AllocationError('DUPLICATE_PARTICIPANT', `Person ${p.personId} is listed twice`);
    }
    seenPersons.add(p.personId);
    for (const a of p.apartments) {
      if (seenApartments.has(a.apartmentId)) {
        throw new AllocationError('DUPLICATE_APARTMENT', `Apartment ${a.apartmentId} is listed twice`);
      }
      seenApartments.add(a.apartmentId);
      rows.push({ ...a, personId: p.personId });
    }
  }
  if (rows.length === 0) {
    throw new AllocationError(
      'NO_PARTICIPATING_APARTMENTS',
      'The selected participants have no apartments in this month',
    );
  }
  rows.sort(compareApartments);

  let apartments: ApartmentAllocation[];
  switch (input.method) {
    case 'EQUAL_PER_APARTMENT': {
      if (!Number.isSafeInteger(input.totalAmount) || input.totalAmount <= 0) {
        throw new AllocationError('INVALID_AMOUNT', 'Total amount must be greater than zero');
      }
      const n = rows.length;
      const base = Math.floor(input.totalAmount / n);
      const remainder = input.totalAmount - base * n; // 0 <= remainder < n
      apartments = rows.map((r, i) => ({
        personId: r.personId,
        apartmentId: r.apartmentId,
        apartmentNumber: r.apartmentNumber,
        unitRate: null,
        amount: Money.fromMinor(base + (i < remainder ? 1 : 0)),
      }));
      break;
    }
    case 'PER_APARTMENT_RATE': {
      if (!Number.isSafeInteger(input.uniformRate) || input.uniformRate <= 0) {
        throw new AllocationError('INVALID_AMOUNT', 'Rate per apartment must be greater than zero');
      }
      apartments = rows.map((r) => ({
        personId: r.personId,
        apartmentId: r.apartmentId,
        apartmentNumber: r.apartmentNumber,
        unitRate: input.uniformRate,
        amount: input.uniformRate,
      }));
      break;
    }
    case 'CUSTOM_PER_APARTMENT': {
      const missing = rows.filter((r) => !input.apartmentRates.has(r.apartmentId)).map((r) => r.apartmentId);
      if (missing.length) {
        throw new AllocationError('MISSING_APARTMENT_RATES', 'Some apartments have no rate', { apartmentIds: missing });
      }
      apartments = rows.map((r) => {
        const rate = input.apartmentRates.get(r.apartmentId)!;
        if (!Number.isSafeInteger(rate) || rate < 0) {
          throw new AllocationError('INVALID_AMOUNT', 'Apartment rate cannot be negative');
        }
        return {
          personId: r.personId,
          apartmentId: r.apartmentId,
          apartmentNumber: r.apartmentNumber,
          unitRate: rate,
          amount: rate,
        };
      });
      break;
    }
  }

  const total = Money.sum(apartments.map((a) => a.amount));
  if (total <= 0) throw new AllocationError('ZERO_TOTAL', 'Expense total must be greater than zero');

  // Per-person totals, in the participants' original order (including persons with no apartments).
  const persons: PersonAllocation[] = input.participants.map((p) => {
    const mine = apartments.filter((a) => a.personId === p.personId);
    return { personId: p.personId, apartmentCount: mine.length, amount: Money.sum(mine.map((a) => a.amount)) };
  });

  return { total, apartments, persons };
}
