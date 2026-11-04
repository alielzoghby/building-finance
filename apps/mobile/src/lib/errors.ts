import type { ErrorCode } from '@bfm/contracts';

/** Arabic messages for the API error codes (packages/contracts/src/errors.ts). */
const messages: Record<ErrorCode, string> = {
  VALIDATION_FAILED: 'في بيانات ناقصة أو غير صحيحة.',
  UNAUTHENTICATED: 'لازم تسجل دخول تاني.',
  INVALID_CREDENTIALS: 'الإيميل أو كلمة السر غلط.',
  USER_INACTIVE: 'الحساب ده متوقف. كلّم مدير النظام.',
  ACCOUNT_LOCKED: 'كلمة السر اتكتبت غلط كذا مرة، فالحساب اتقفل مؤقتاً. جرّب تاني بعد شوية أو اطلب من المدير يغيّر كلمة السر.',
  WRONG_PASSWORD: 'كلمة السر الحالية غلط.',
  LATE_JOIN_NOT_APPLICABLE: 'الشقة دي مش داخلة في حساب شهر مفتوح (اتاستلمت بعد المهلة أو الشهر مقفول/جاهز للقفل).',
  FORBIDDEN: 'مش مسموح لك تعمل العملية دي.',
  NOT_FOUND: 'العنصر ده مش موجود.',
  CONFLICT: 'في تعارض مع بيانات موجودة.',
  ALREADY_BOOTSTRAPPED: 'العمارة متسجلة بالفعل.',
  EMAIL_TAKEN: 'الإيميل ده مستخدم قبل كده.',
  APARTMENT_NUMBER_TAKEN: 'رقم الشقة ده موجود قبل كده.',
  APARTMENT_NUMBERS_TAKEN: 'فيه أرقام شقق موجودة قبل كده، ومفيش ولا شقة اتضافت.',
  ASSIGNMENT_OVERLAP: 'الفترة دي متداخلة مع مسؤولية موجودة على نفس الشقة.',
  ASSIGNMENT_INVALID_DATES: 'التواريخ غير صحيحة لفترة المسؤولية.',
  NO_CURRENT_ASSIGNMENT: 'الشقة مالهاش مسؤول حالي.',
  PERSON_INACTIVE: 'الشخص ده غير نشط.',
  PERSON_HAS_OPEN_ASSIGNMENTS: 'الشخص لسه مسؤول عن شقق. انقل أو أنهِ المسؤولية الأول.',
  APARTMENT_INACTIVE: 'الشقة غير نشطة.',
  APARTMENT_HAS_OPEN_ASSIGNMENT: 'أنهِ مسؤولية الشقة الحالية الأول.',
  CANNOT_MODIFY_SELF: 'مينفعش تغيّر صلاحيتك أو توقف حسابك بنفسك.',
  MONTH_NOT_NEXT: 'لازم تفتح الشهور بالترتيب. حدّث الصفحة وحاول تاني.',
  MONTH_NOT_STARTED: 'الشهر ده لسه ما بدأش. تقدر تفتحه من أول يوم فيه.',
  MONTH_NOT_LATEST: 'تقدر تحذف آخر شهر بس.',
  MONTH_CANNOT_CLOSE: 'الشهر ده مش جاهز للقفل.',
  CLOSING_AMOUNT_INVALID: 'المبلغ أكبر من الفائض أو العجز المتاح.',
  MONTH_NOT_CLOSED: 'الشهر ده لسه ما اتقفلش.',
  MONTH_HAS_DATA: 'الشهر ده فيه مصروفات معتمدة أو تحصيلات أو تسويات أو حركات خزينة، فمينفعش يتحذف.',
  MONTH_NOT_EDITABLE: 'الشهر ده مش بيقبل تعديل مصروفات (جاهز للمراجعة أو مقفول).',
  INVALID_STATUS_TRANSITION: 'مينفعش تغيّر حالة الشهر للحالة دي.',
  EXPENSE_NOT_DRAFT: 'المصروف ده مش مسودة.',
  EXPENSE_NOT_APPROVED: 'المصروف ده مش معتمد.',
  EXPENSE_NOT_EDITABLE: 'المصروف ده ملغي أو معكوس ومينفعش يتعدل.',
  REASON_REQUIRED: 'اكتب سبب التعديل.',
  ALLOCATION_INVALID: 'التوزيع غير صحيح.',
  UNKNOWN_PARTICIPANTS: 'فيه مشاركين مش موجودين.',
  TEMPLATE_NOT_LINKED: 'المصروف ده مش متولد من مصروف متكرر.',
  SETUP_COMPLETED: 'التجهيز اتعتمد خلاص، فالمسح والتعديل الحر مش متاحين. ممكن ترجع لوضع التجهيز من الإعدادات لو لسه مفيش شهور.',
  SETUP_ALREADY_COMPLETED: 'التجهيز معتمد بالفعل.',
  SETUP_CANNOT_REOPEN: 'مينفعش ترجع لوضع التجهيز بعد فتح أول شهر.',
  SETUP_NOT_COMPLETED: 'لازم تعتمد التجهيز الأول.',
  START_DATE_LOCKED: 'مينفعش تغيّر أول شهر بعد ما فتحت شهر محاسبي.',
  DUE_WOULD_BE_NEGATIVE: 'العملية دي هتخلي المستحق على الساكن بالسالب، وده مش مسموح (مفيش رصيد دائن للساكن).',
  ADJUSTMENT_NOT_POSTED: 'التسوية دي معكوسة بالفعل.',
  OVERDRAFT_REQUIRES_APPROVAL: 'الرصيد مش كفاية، والعملية دي هتخلي الحساب بالسالب. لازم موافقة المدير مع ذكر السبب.',
  PAYMENT_ALLOCATION_INVALID: 'توزيع الدفعة غير صحيح.',
  EXTRA_NOT_CONFIRMED: 'فيه جزء من المبلغ هيتسجل مساهمة إضافية والساكن لسه عليه متأخرات. أكّد الأول.',
  PAYMENT_NOT_POSTED: 'العملية دي معكوسة بالفعل.',
  EXPENSE_OVERPAID: 'المبلغ أكبر من المتبقي للمورد في المصروف ده.',
  EXPENSE_HAS_PAYMENTS: 'المصروف ده اتدفع منه للمورد. اعكس مدفوعات المورد الأول.',
  EXPENSE_TOTAL_BELOW_PAID: 'القيمة الجديدة أقل من اللي اتدفع للمورد فعلاً.',
  DATE_IN_FUTURE: 'التاريخ مينفعش يكون في المستقبل.',
  OVER_BUDGET_NOT_CONFIRMED: 'الصرف ده هيعدّي المبلغ المحدد للبند. أكّد إنك عايز تسجله كتجاوز.',
  CREDIT_INSUFFICIENT: 'المبلغ أكبر من رصيد الساكن عند العمارة.',
  CREDIT_ALREADY_USED: 'الرصيد اللي اتعمل من الدفعة دي اتصرف أو اتخصم خلاص، فمينفعش تتعكس.',
  USE_PAYMENT_REVERSAL: 'المصروف ده دفعه ساكن من جيبه. اعكس إيصال الساكن بدل كده.',
  NOTHING_TO_APPLY: 'مفيش رصيد للساكن أو مفيش عليه مستحقات يتخصم منها.',
  PERSON_IN_USE: 'الشخص ده داخل في مصروفات، فمينفعش يتمسح. ممكن توقفه بدل كده.',
  APARTMENT_IN_USE: 'الشقة دي داخلة في مصروفات، فمينفعش تتمسح. ممكن توقفها بدل كده.',
  IDEMPOTENCY_KEY_REQUIRED: 'حصل خطأ في الطلب. حاول تاني.',
  IDEMPOTENCY_KEY_REUSED: 'حصل خطأ في الطلب. حاول تاني.',
  INTERNAL: 'حصل خطأ في السيرفر. حاول تاني بعد شوية.',
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | 'NETWORK',
    readonly details?: unknown,
  ) {
    super(code);
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'NETWORK') return 'مفيش اتصال بالسيرفر. اتأكد من الإنترنت.';
    if (err.code === 'ACCOUNT_LOCKED') {
      const secs = Number((err.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds ?? 0);
      if (secs > 0) return `كلمة السر اتكتبت غلط كذا مرة، فالحساب اتقفل مؤقتاً. جرّب تاني بعد ${Math.ceil(secs / 60)} دقيقة.`;
    }
    return messages[err.code] ?? messages.INTERNAL;
  }
  return messages.INTERNAL;
}

/** Field-level validation messages from a VALIDATION_FAILED response, keyed by field path. */
export function fieldErrors(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError) || err.code !== 'VALIDATION_FAILED' || !Array.isArray(err.details)) return {};
  const out: Record<string, string> = {};
  for (const d of err.details as { path?: string }[]) {
    if (d.path && !out[d.path]) out[d.path] = 'قيمة غير صحيحة';
  }
  return out;
}
