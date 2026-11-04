/**
 * Payment allocation and classification (BRD v1.1 §6, USER_FLOWS §7, approved 2026-11-03).
 *
 * Classification of each allocated amount, by comparing the due month with the calendar month
 * of the payment's received date (building timezone):
 *   due month <  received month → ARREARS → RESERVE   (opening period is always ARREARS)
 *   due month == received month → CURRENT → OPERATING
 *   due month >  received month → ADVANCE → OPERATING (prepayment for an already-created month)
 * Unallocated money → EXTRA_CONTRIBUTION → RESERVE (never a resident credit balance).
 */
import { Money } from './money';

export interface YearMonth {
  year: number;
  month: number;
}

export type DuesClass = 'CURRENT' | 'ARREARS' | 'ADVANCE';
export type LedgerClass = DuesClass | 'EXTRA';
export type AccountType = 'OPERATING' | 'RESERVE';

export const ACCOUNT_FOR: Record<LedgerClass, AccountType> = {
  CURRENT: 'OPERATING',
  ADVANCE: 'OPERATING',
  ARREARS: 'RESERVE',
  EXTRA: 'RESERVE',
};

export const TRANSACTION_TYPE_FOR: Record<LedgerClass, string> = {
  CURRENT: 'DUES_CURRENT',
  ADVANCE: 'DUES_ADVANCE',
  ARREARS: 'DUES_ARREARS',
  EXTRA: 'EXTRA_CONTRIBUTION',
};

const ymIndex = (ym: YearMonth) => ym.year * 12 + (ym.month - 1);

export function classifyDue(due: YearMonth & { isOpening?: boolean }, received: YearMonth): DuesClass {
  if (due.isOpening) return 'ARREARS';
  const d = ymIndex(due);
  const r = ymIndex(received);
  return d < r ? 'ARREARS' : d === r ? 'CURRENT' : 'ADVANCE';
}

export interface OutstandingMonth extends YearMonth {
  monthId: string;
  isOpening?: boolean;
  remaining: Money;
}

export interface AllocationLine {
  monthId: string;
  amount: Money;
  classification: DuesClass;
}

export interface PaymentPlan {
  allocations: AllocationLine[];
  extra: Money;
  /** Amount entering each ledger class (non-zero only). Sum = payment total. */
  ledger: { cls: LedgerClass; amount: Money }[];
  /** True when money is left unallocated while the person still owes something. */
  extraWhileOutstanding: boolean;
}

export type PaymentAllocationErrorCode =
  | 'INVALID_AMOUNT'
  | 'UNKNOWN_MONTH'
  | 'DUPLICATE_MONTH'
  | 'EXCEEDS_REMAINING'
  | 'EXCEEDS_PAYMENT';

export class PaymentAllocationError extends Error {
  constructor(
    readonly code: PaymentAllocationErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'PaymentAllocationError';
  }
}

function sortOldestFirst<T extends YearMonth & { isOpening?: boolean }>(months: T[]): T[] {
  return [...months].sort((a, b) => {
    if (!!a.isOpening !== !!b.isOpening) return a.isOpening ? -1 : 1;
    return ymIndex(a) - ymIndex(b);
  });
}

function buildPlan(total: Money, lines: AllocationLine[], outstanding: OutstandingMonth[]): PaymentPlan {
  const allocated = Money.sum(lines.map((l) => l.amount));
  const extra = Money.subtract(total, allocated);
  const byClass = new Map<LedgerClass, Money>();
  for (const l of lines) byClass.set(l.classification, Money.add(byClass.get(l.classification) ?? Money.zero, l.amount));
  if (extra > 0) byClass.set('EXTRA', extra);
  const order: LedgerClass[] = ['CURRENT', 'ADVANCE', 'ARREARS', 'EXTRA'];
  const remainingAfter = Money.subtract(Money.sum(outstanding.map((o) => o.remaining)), allocated);
  return {
    allocations: lines,
    extra,
    ledger: order.filter((c) => (byClass.get(c) ?? 0) > 0).map((cls) => ({ cls, amount: byClass.get(cls)! })),
    extraWhileOutstanding: extra > 0 && remainingAfter > 0,
  };
}

/** AUTO: oldest outstanding month first (opening period first), until the payment is exhausted. */
export function planAutoAllocation(total: Money, outstanding: OutstandingMonth[], received: YearMonth): PaymentPlan {
  if (!Number.isSafeInteger(total) || total <= 0) throw new PaymentAllocationError('INVALID_AMOUNT', 'Payment must be greater than zero');
  let left = total;
  const lines: AllocationLine[] = [];
  for (const m of sortOldestFirst(outstanding)) {
    if (left <= 0) break;
    if (m.remaining <= 0) continue;
    const amount = Money.min(left, m.remaining);
    lines.push({ monthId: m.monthId, amount, classification: classifyDue(m, received) });
    left = Money.subtract(left, amount);
  }
  return buildPlan(total, lines, outstanding);
}

/** MANUAL: the user chooses the amount per month. Never above a month's remaining or the payment total. */
export function planManualAllocation(
  total: Money,
  outstanding: OutstandingMonth[],
  requested: { monthId: string; amount: Money }[],
  received: YearMonth,
): PaymentPlan {
  if (!Number.isSafeInteger(total) || total <= 0) throw new PaymentAllocationError('INVALID_AMOUNT', 'Payment must be greater than zero');
  const byId = new Map(outstanding.map((o) => [o.monthId, o]));
  const seen = new Set<string>();
  const lines: AllocationLine[] = [];
  for (const r of requested) {
    if (!Number.isSafeInteger(r.amount) || r.amount < 0) throw new PaymentAllocationError('INVALID_AMOUNT', 'Amounts cannot be negative');
    if (r.amount === 0) continue;
    if (seen.has(r.monthId)) throw new PaymentAllocationError('DUPLICATE_MONTH', 'A month is listed twice', { monthId: r.monthId });
    seen.add(r.monthId);
    const m = byId.get(r.monthId);
    if (!m) throw new PaymentAllocationError('UNKNOWN_MONTH', 'Month has no outstanding dues', { monthId: r.monthId });
    if (r.amount > m.remaining) {
      throw new PaymentAllocationError('EXCEEDS_REMAINING', 'Amount is more than the remaining due for the month', {
        monthId: r.monthId,
        remaining: Money.toDecimalString(m.remaining),
      });
    }
    lines.push({ monthId: m.monthId, amount: r.amount, classification: classifyDue(m, received) });
  }
  const allocated = Money.sum(lines.map((l) => l.amount));
  if (allocated > total) throw new PaymentAllocationError('EXCEEDS_PAYMENT', 'Allocations are more than the amount received');
  // keep oldest-first order for display
  const order = new Map(sortOldestFirst(outstanding).map((o, i) => [o.monthId, i]));
  lines.sort((a, b) => order.get(a.monthId)! - order.get(b.monthId)!);
  return buildPlan(total, lines, outstanding);
}

// ---------------------------------------------------------------------------
// Re-allocation when a month's paid amount becomes larger than its due
// (an approved expense was reduced/reversed, or an adjustment lowered the due).
// ---------------------------------------------------------------------------

export interface ExistingAllocation {
  allocationId: string;
  paymentId: string;
  /** Calendar month of the payment's received date. */
  received: YearMonth;
  /** Used to take back from the most recent payments first. */
  paymentSeq: number;
  amount: Money;
}

export interface PersonMonthState extends YearMonth {
  monthId: string;
  isOpening?: boolean;
  due: Money;
  allocations: ExistingAllocation[];
}

export interface ReallocationMove {
  paymentId: string;
  fromMonthId: string;
  fromClass: DuesClass;
  /** null = becomes extra contribution */
  toMonthId: string | null;
  toClass: LedgerClass;
  amount: Money;
}

export interface ReallocationPlan {
  /** Allocation rows to void and the amount each keeps (re-created as a new ACTIVE row if > 0). */
  reduce: { allocationId: string; paymentId: string; monthId: string; keep: Money }[];
  moves: ReallocationMove[];
}

/**
 * For every month where paid > due, takes the excess back from the most recent payments first and
 * re-allocates it, payment by payment, to the person's oldest months that still have remaining dues.
 * What cannot be placed becomes an extra contribution of that payment.
 */
export function planReallocation(months: PersonMonthState[]): ReallocationPlan {
  const state = sortOldestFirst(
    months.map((m) => {
      const paid = Money.sum(m.allocations.map((a) => a.amount));
      return { ...m, paid, remaining: Money.max(Money.zero, Money.subtract(m.due, paid)) };
    }),
  );

  const reduce: ReallocationPlan['reduce'] = [];
  const moves: ReallocationMove[] = [];

  for (const m of state) {
    let excess = Money.subtract(m.paid, m.due);
    if (excess <= 0) continue;
    const newestFirst = [...m.allocations].sort((a, b) => b.paymentSeq - a.paymentSeq);
    for (const a of newestFirst) {
      if (excess <= 0) break;
      const take = Money.min(excess, a.amount);
      excess = Money.subtract(excess, take);
      reduce.push({ allocationId: a.allocationId, paymentId: a.paymentId, monthId: m.monthId, keep: Money.subtract(a.amount, take) });
      const fromClass = classifyDue(m, a.received);

      // Place `take` into the oldest months with remaining dues (not the month being reduced).
      let left = take;
      for (const target of state) {
        if (left <= 0) break;
        if (target.monthId === m.monthId || target.remaining <= 0) continue;
        const amount = Money.min(left, target.remaining);
        target.remaining = Money.subtract(target.remaining, amount);
        left = Money.subtract(left, amount);
        moves.push({ paymentId: a.paymentId, fromMonthId: m.monthId, fromClass, toMonthId: target.monthId, toClass: classifyDue(target, a.received), amount });
      }
      if (left > 0) {
        moves.push({ paymentId: a.paymentId, fromMonthId: m.monthId, fromClass, toMonthId: null, toClass: 'EXTRA', amount: left });
      }
    }
  }
  return { reduce, moves };
}
