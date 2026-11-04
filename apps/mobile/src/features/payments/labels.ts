import type { PaymentMethod } from '@bfm/contracts';
import { monthLabel } from '@/lib/format';

export const methodLabels: Record<PaymentMethod, string> = {
  CASH: 'كاش',
  INSTAPAY: 'InstaPay',
  BANK: 'تحويل بنكي',
  OTHER: 'أخرى',
};

export const accountLabels = { OPERATING: 'الرصيد التشغيلي', RESERVE: 'الحصالة' } as const;

export const classLabels = { CURRENT: 'الشهر الحالي ← تشغيلي', ARREARS: 'متأخرات ← الحصالة', ADVANCE: 'مقدّم ← تشغيلي' } as const;

export const ledgerTypeLabels: Record<string, string> = {
  OPENING_BALANCE: 'رصيد افتتاحي',
  DUES_CURRENT: 'تحصيل الشهر الحالي',
  DUES_ADVANCE: 'تحصيل مقدّم',
  DUES_ARREARS: 'تحصيل متأخرات',
  EXTRA_CONTRIBUTION: 'مساهمة إضافية',
  EXPENSE_PAYMENT: 'دفع مصروف',
  MANUAL_DEPOSIT: 'إيداع يدوي',
  MANUAL_WITHDRAWAL: 'سحب يدوي',
  TRANSFER: 'تحويل داخلي',
  REALLOCATION: 'إعادة توزيع',
  SURPLUS_TRANSFER: 'ترحيل فائض',
  RESERVE_LOAN: 'سلفة من الحصالة',
  RESERVE_LOAN_REPAYMENT: 'استرداد سلفة الحصالة',
  DEFICIT_COVERAGE: 'تغطية عجز',
  REVERSAL: 'عكس عملية',
  CREDIT_REFUND: 'رد مبلغ لساكن',
};

export const paymentKindLabels = {
  COLLECTION: 'تحصيل',
  ON_BEHALF: 'دفع مصروف من جيبه',
  CREDIT_APPLICATION: 'خصم من رصيده عند العمارة',
} as const;

export function periodLabel(p: { year: number; month: number; isOpening: boolean }) {
  return p.isOpening ? 'رصيد افتتاحي' : monthLabel(p.year, p.month);
}
