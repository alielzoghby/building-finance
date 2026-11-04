import { todayInTimeZone } from '@bfm/domain';

export const BUILDING_TZ = 'Africa/Cairo';

export function today(): string {
  return todayInTimeZone(BUILDING_TZ);
}

const dateFormatter = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

/** "1200.50" → "1,200.50 ج.م" — string-based, no float conversion. */
export function formatMoney(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const negative = value.startsWith('-');
  const [whole = '0', frac = ''] = value.replace('-', '').split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}.${frac.padEnd(2, '0').slice(0, 2)} ج.م`;
}

export const MONEY_INPUT_RE = /^\d{1,10}(\.\d{1,2})?$/;

const MONTH_NAMES = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

export function monthLabel(year: number, month: number): string {
  return `${MONTH_NAMES[month - 1]} ${year}`;
}

/** "2026-03-01" → "1 مارس 2026" (English digits, like the rest of the numbers) */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return dateFormatter.format(new Date(`${iso}T00:00:00Z`));
}
