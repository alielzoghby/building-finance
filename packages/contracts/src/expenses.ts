import { z } from 'zod';
import { IsoDateSchema, OptionalText, ReasonSchema, RequiredText, UuidSchema } from './common';

/** Money on the wire: decimal string with up to 2 decimals, e.g. "1200" or "333.34". Never a JS number. */
export const MoneyStringSchema = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, 'invalid amount');
export type MoneyString = string;

export const AllocationMethodSchema = z.enum(['EQUAL_PER_APARTMENT', 'PER_APARTMENT_RATE', 'CUSTOM_PER_APARTMENT']);
export type AllocationMethodValue = z.infer<typeof AllocationMethodSchema>;

export const MonthStatusSchema = z.enum(['OPEN', 'ACTIVE', 'READY', 'CLOSED']);
export type MonthStatus = z.infer<typeof MonthStatusSchema>;

export const ApprovalStatusSchema = z.enum(['DRAFT', 'APPROVED', 'CANCELLED', 'REVERSED']);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export type PaymentStatus = 'UNPAID' | 'PARTIAL' | 'PAID';

// ---------- Accounting months ----------

/** Months are created in sequence: the body must name the expected next month (guards against double creation). */
export const CreateMonthRequestSchema = z.object({
  year: z.int().min(2000).max(2100),
  month: z.int().min(1).max(12),
});
export type CreateMonthRequest = z.infer<typeof CreateMonthRequestSchema>;

export const ChangeMonthStatusRequestSchema = z.object({
  status: z.enum(['ACTIVE', 'READY']),
});
export type ChangeMonthStatusRequest = z.infer<typeof ChangeMonthStatusRequestSchema>;

export interface MonthDto {
  id: string;
  year: number;
  month: number;
  periodType: 'OPENING' | 'REGULAR';
  status: MonthStatus;
  openedAt: string | null;
  activatedAt: string | null;
  readyAt: string | null;
  closedAt: string | null;
  counts: { draft: number; approved: number; cancelled: number; reversed: number };
  /** Sum of APPROVED expense totals. */
  approvedTotal: MoneyString;
}

export interface NextMonthDto {
  year: number;
  month: number;
  /** First day of that month. */
  startsOn: string;
  /** A month can be opened only once it has started. */
  canCreate: boolean;
}

export interface GenerateRecurringResultDto {
  created: number;
  skipped: number;
}

// ---------- Expense definition (shared by templates and monthly expenses) ----------

const ApartmentRateSchema = z.object({ apartmentId: UuidSchema, rate: MoneyStringSchema });

const expenseDefinitionShape = {
  name: RequiredText(),
  description: OptionalText(),
  supplierName: OptionalText(200),
  allocationMethod: AllocationMethodSchema,
  /** EQUAL_PER_APARTMENT only. */
  totalAmount: MoneyStringSchema.nullish(),
  /** PER_APARTMENT_RATE only. */
  uniformRate: MoneyStringSchema.nullish(),
  participantPersonIds: z.array(UuidSchema).min(1).max(500),
  /** CUSTOM_PER_APARTMENT only. */
  apartmentRates: z.array(ApartmentRateSchema).max(2000).nullish(),
};

type DefinitionLike = {
  allocationMethod: AllocationMethodValue;
  totalAmount?: string | null;
  uniformRate?: string | null;
  participantPersonIds: string[];
  apartmentRates?: { apartmentId: string }[] | null;
};

function refineDefinition(v: DefinitionLike, ctx: z.RefinementCtx, amountKey: 'totalAmount' | 'defaultAmount') {
  const amount = amountKey === 'totalAmount' ? v.totalAmount : (v as unknown as { defaultAmount?: string | null }).defaultAmount;
  // A valid money string is > 0 iff it contains a non-zero digit (no float parsing).
  const positive = (s?: string | null) => !!s && /[1-9]/.test(s);
  if (v.allocationMethod === 'EQUAL_PER_APARTMENT' && !positive(amount)) {
    ctx.addIssue({ code: 'custom', path: [amountKey], message: 'required and > 0 for equal distribution' });
  }
  if (v.allocationMethod === 'PER_APARTMENT_RATE' && !positive(v.uniformRate)) {
    ctx.addIssue({ code: 'custom', path: ['uniformRate'], message: 'required and > 0 for per-apartment rate' });
  }
  if (new Set(v.participantPersonIds).size !== v.participantPersonIds.length) {
    ctx.addIssue({ code: 'custom', path: ['participantPersonIds'], message: 'duplicate participants' });
  }
  const ids = (v.apartmentRates ?? []).map((r) => r.apartmentId);
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({ code: 'custom', path: ['apartmentRates'], message: 'duplicate apartments' });
  }
}

// ---------- Templates ----------

export const ExpenseTemplateRequestSchema = z
  .object({
    name: expenseDefinitionShape.name,
    description: expenseDefinitionShape.description,
    supplierName: expenseDefinitionShape.supplierName,
    allocationMethod: expenseDefinitionShape.allocationMethod,
    defaultAmount: MoneyStringSchema.nullish(),
    uniformRate: expenseDefinitionShape.uniformRate,
    participantPersonIds: expenseDefinitionShape.participantPersonIds,
    apartmentRates: expenseDefinitionShape.apartmentRates,
    validFrom: IsoDateSchema,
    validTo: IsoDateSchema.nullish(),
    isActive: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    refineDefinition(v, ctx, 'defaultAmount');
    if (v.validTo && v.validTo < v.validFrom) {
      ctx.addIssue({ code: 'custom', path: ['validTo'], message: 'must be on or after validFrom' });
    }
  });
export type ExpenseTemplateRequest = z.infer<typeof ExpenseTemplateRequestSchema>;

export interface ExpenseTemplateDto {
  id: string;
  name: string;
  description: string | null;
  supplierName: string | null;
  allocationMethod: AllocationMethodValue;
  defaultAmount: MoneyString | null;
  uniformRate: MoneyString | null;
  participants: { personId: string; personName: string }[];
  apartmentRates: { apartmentId: string; apartmentNumber: string; rate: MoneyString }[];
  validFrom: string;
  validTo: string | null;
  isActive: boolean;
}

// ---------- Monthly expenses ----------

export const CreateExpenseRequestSchema = z
  .object({ monthId: UuidSchema, expenseDate: IsoDateSchema, ...expenseDefinitionShape })
  .superRefine((v, ctx) => refineDefinition(v, ctx, 'totalAmount'));
export type CreateExpenseRequest = z.infer<typeof CreateExpenseRequestSchema>;

/** Full replacement of the expense definition. Editing an APPROVED expense requires a reason. */
export const UpdateExpenseRequestSchema = z
  .object({
    expenseDate: IsoDateSchema,
    ...expenseDefinitionShape,
    reason: ReasonSchema.nullish(),
    // A lower total can re-allocate resident payments between accounts (see payments.ts overdraft rule).
    approveOverdraft: z.boolean().optional(),
    overdraftReason: ReasonSchema.nullish(),
  })
  .superRefine((v, ctx) => refineDefinition(v, ctx, 'totalAmount'));
export type UpdateExpenseRequest = z.infer<typeof UpdateExpenseRequestSchema>;

export const ReasonRequestSchema = z.object({ reason: ReasonSchema });
export type ReasonRequest = z.infer<typeof ReasonRequestSchema>;

export interface ExpenseParticipantDto {
  personId: string;
  personName: string;
  /** Filled from the approval snapshot; null while DRAFT. */
  apartmentCount: number | null;
  amount: MoneyString | null;
}

export interface ExpenseAllocationDto {
  personId: string;
  personName: string;
  apartmentId: string;
  apartmentNumber: string;
  unitRate: MoneyString | null;
  amount: MoneyString;
}

export interface ExpenseDto {
  id: string;
  monthId: string;
  monthYear: number;
  monthNumber: number;
  monthStatus: MonthStatus;
  templateId: string | null;
  name: string;
  description: string | null;
  supplierName: string | null;
  expenseType: 'RECURRING' | 'VARIABLE';
  allocationMethod: AllocationMethodValue;
  totalAmount: MoneyString;
  uniformRate: MoneyString | null;
  expenseDate: string;
  approvalStatus: ApprovalStatus;
  paymentStatus: PaymentStatus;
  approvedAt: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  participants: ExpenseParticipantDto[];
  apartmentRates: { apartmentId: string; apartmentNumber: string; rate: MoneyString }[];
  /** Approval snapshot (empty while DRAFT). */
  allocations: ExpenseAllocationDto[];
}

export interface ExpenseSummaryDto {
  id: string;
  name: string;
  expenseType: 'RECURRING' | 'VARIABLE';
  allocationMethod: AllocationMethodValue;
  totalAmount: MoneyString;
  approvalStatus: ApprovalStatus;
  paymentStatus: PaymentStatus;
  participantCount: number;
  /** Actually spent so far (posted supplier payments). */
  spentAmount: MoneyString;
}

/** Live calculation with the current assignments (as of day 1 of the expense month). Nothing is saved. */
export type ExpensePreviewDto =
  | {
      ok: true;
      total: MoneyString;
      persons: {
        personId: string;
        personName: string;
        apartmentCount: number;
        amount: MoneyString;
        apartments: { apartmentId: string; apartmentNumber: string; amount: MoneyString }[];
      }[];
    }
  | { ok: false; code: string; message: string; details?: unknown };

export interface BulkApproveResultDto {
  approved: string[];
  failed: { expenseId: string; name: string; code: string; message: string }[];
}

/** Participants for a month: persons with apartments on day 1 of the month. */
export interface MonthParticipantOptionDto {
  personId: string;
  personName: string;
  apartments: { apartmentId: string; apartmentNumber: string }[];
}
