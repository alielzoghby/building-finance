import { describe, expect, it } from 'vitest';
import { Money, MoneyError, MAX_MINOR_UNITS } from './money';

describe('Money.parse', () => {
  it.each([
    ['0', 0],
    ['1200', 120000],
    ['1200.5', 120050],
    ['1200.05', 120005],
    ['0.01', 1],
    ['-12.05', -1205],
    ['  333.33 ', 33333],
    ['9999999999.99', MAX_MINOR_UNITS],
  ])('parses %s', (input, minor) => {
    expect(Money.parse(input)).toBe(minor);
  });

  it.each(['', 'abc', '1,200', '1.234', '1e3', '.5', '12.', '--1', '+1', 'NaN', '10000000000'])(
    'rejects %s',
    (input) => {
      expect(() => Money.parse(input)).toThrow(MoneyError);
    },
  );

  it('normalises negative zero', () => {
    expect(Object.is(Money.parse('-0.00'), 0)).toBe(true);
  });
});

describe('Money.toDecimalString', () => {
  it.each([
    [0, '0.00'],
    [1, '0.01'],
    [120005, '1200.05'],
    [-1205, '-12.05'],
    [33334, '333.34'],
  ])('formats %d', (minor, str) => {
    expect(Money.toDecimalString(Money.fromMinor(minor))).toBe(str);
  });

  it('round-trips through parse', () => {
    for (const minor of [0, 1, 99, 100, 101, 33333, 120000, -1, -99, MAX_MINOR_UNITS]) {
      const m = Money.fromMinor(minor);
      expect(Money.parse(Money.toDecimalString(m))).toBe(m);
    }
  });
});

describe('Money arithmetic', () => {
  it('avoids floating point drift (0.1 + 0.2)', () => {
    const r = Money.add(Money.parse('0.1'), Money.parse('0.2'));
    expect(Money.toDecimalString(r)).toBe('0.30');
  });

  it('adds, subtracts, multiplies and sums', () => {
    const a = Money.parse('200');
    expect(Money.multiply(a, 3)).toBe(60000);
    expect(Money.subtract(a, Money.parse('0.01'))).toBe(19999);
    expect(Money.sum([a, a, Money.parse('0.50')])).toBe(40050);
    expect(Money.sum([])).toBe(0);
  });

  it('rejects non-integer inputs and quantities', () => {
    expect(() => Money.fromMinor(1.5)).toThrow(MoneyError);
    expect(() => Money.multiply(Money.parse('1'), 1.5)).toThrow(MoneyError);
  });

  it('rejects overflow beyond NUMERIC(12,2)', () => {
    const max = Money.fromMinor(MAX_MINOR_UNITS);
    expect(() => Money.add(max, Money.fromMinor(1))).toThrow(MoneyError);
  });

  it('compares', () => {
    const a = Money.parse('1');
    const b = Money.parse('2');
    expect(Money.compare(a, b)).toBe(-1);
    expect(Money.compare(b, a)).toBe(1);
    expect(Money.compare(a, a)).toBe(0);
    expect(Money.min(a, b)).toBe(a);
    expect(Money.max(a, b)).toBe(b);
  });
});
