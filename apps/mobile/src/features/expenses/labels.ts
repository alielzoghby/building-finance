import type { AllocationMethodValue, ApprovalStatus, MonthStatus, PaymentStatus } from '@bfm/contracts';

export const methodLabels: Record<AllocationMethodValue, string> = {
  EQUAL_PER_APARTMENT: 'بالتساوي على الشقق',
  PER_APARTMENT_RATE: 'مبلغ ثابت لكل شقة',
  CUSTOM_PER_APARTMENT: 'مبلغ مختلف لكل شقة',
};

export const approvalLabels: Record<ApprovalStatus, { label: string; tone: 'neutral' | 'success' | 'danger' }> = {
  DRAFT: { label: 'مسودة', tone: 'neutral' },
  APPROVED: { label: 'معتمد', tone: 'success' },
  CANCELLED: { label: 'ملغي', tone: 'danger' },
  REVERSED: { label: 'معكوس', tone: 'danger' },
};

export const paymentLabels: Record<PaymentStatus, string> = {
  UNPAID: 'لم يُدفع للمورد',
  PARTIAL: 'مدفوع جزئياً',
  PAID: 'مدفوع للمورد',
};

export const monthStatusLabels: Record<MonthStatus, { label: string; tone: 'neutral' | 'success' | 'danger' }> = {
  OPEN: { label: 'مفتوح (تجهيز)', tone: 'neutral' },
  ACTIVE: { label: 'نشط', tone: 'success' },
  READY: { label: 'جاهز للمراجعة', tone: 'neutral' },
  CLOSED: { label: 'مقفول', tone: 'danger' },
};

export const allocationReasonLabels: Record<string, string> = {
  NO_PARTICIPANTS: 'لازم تختار مشارك واحد على الأقل.',
  NO_PARTICIPATING_APARTMENTS: 'المشاركين المختارين مالهمش شقق في أول يوم من الشهر.',
  MISSING_APARTMENT_RATES: 'فيه شقق مشاركة من غير مبلغ. كمّل المبالغ الأول.',
  INVALID_AMOUNT: 'المبلغ غير صحيح.',
  ZERO_TOTAL: 'إجمالي المصروف لازم يكون أكبر من صفر.',
  DUPLICATE_PARTICIPANT: 'فيه مشارك متكرر.',
  DUPLICATE_APARTMENT: 'فيه شقة متكررة.',
};
