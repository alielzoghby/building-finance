/**
 * Money is represented as an integer number of minor units (piastres, 1/100 EGP).
 * Floating-point arithmetic is never used for amounts.
 *
 * DB columns are NUMERIC(12,2): max 9,999,999,999.99 → 999,999,999,999 piastres,
 * which is well inside Number.MAX_SAFE_INTEGER (≈ 9.007e15).
 */

declare const MoneyBrand: unique symbol;
export type Money = number & { readonly [MoneyBrand]: 'Money' };

export const MAX_MINOR_UNITS = 999_999_999_999;

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

function assertMinor(value: number): asserts value is Money {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`Money must be an integer number of piastres, got ${value}`);
  }
  if (Math.abs(value) > MAX_MINOR_UNITS) {
    throw new MoneyError(`Money out of range: ${value}`);
  }
}

export const Money = {
  zero: 0 as Money,

  /** From an integer number of piastres. */
  fromMinor(minor: number): Money {
    assertMinor(minor);
    return minor;
  },

  /**
   * Parse a decimal string such as "1200", "1200.5", "-12.05".
   * Rejects more than 2 decimal places, exponents, separators and anything non-numeric.
   * Also accepts the string form Postgres returns for NUMERIC.
   */
  parse(input: string): Money {
    const s = input.trim();
    const m = /^(-)?(\d{1,10})(?:\.(\d{1,2}))?$/.exec(s);
    if (!m) throw new MoneyError(`Invalid money amount: "${input}"`);
    const [, sign, whole, frac = ''] = m;
    const minor = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
    const value = sign ? -minor : minor;
    assertMinor(value);
    return (value === 0 ? 0 : value) as Money; // normalise -0
  },

  /** Canonical decimal string with exactly 2 decimals, e.g. "1200.00". Safe for NUMERIC params. */
  toDecimalString(m: Money): string {
    const negative = m < 0;
    const abs = Math.abs(m);
    const whole = Math.floor(abs / 100);
    const frac = String(abs % 100).padStart(2, '0');
    return `${negative ? '-' : ''}${whole}.${frac}`;
  },

  add(...values: Money[]): Money {
    let total = 0;
    for (const v of values) total += v;
    assertMinor(total);
    return total;
  },

  subtract(a: Money, b: Money): Money {
    const r = a - b;
    assertMinor(r);
    return r;
  },

  /** Multiply by an integer quantity (e.g. rate × apartment count). */
  multiply(a: Money, quantity: number): Money {
    if (!Number.isSafeInteger(quantity)) {
      throw new MoneyError(`Quantity must be an integer, got ${quantity}`);
    }
    const r = a * quantity;
    assertMinor(r);
    return r === 0 ? Money.zero : r;
  },

  sum(values: readonly Money[]): Money {
    return Money.add(...values);
  },

  compare(a: Money, b: Money): -1 | 0 | 1 {
    return a < b ? -1 : a > b ? 1 : 0;
  },

  min(a: Money, b: Money): Money {
    return a <= b ? a : b;
  },

  max(a: Money, b: Money): Money {
    return a >= b ? a : b;
  },

  isZero: (m: Money) => m === 0,
  isPositive: (m: Money) => m > 0,
  isNegative: (m: Money) => m < 0,
};
