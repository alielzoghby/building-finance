import { z } from 'zod';
import { IsoDateSchema, OptionalText, ReasonSchema, UuidSchema } from './common';
import { MoneyStringSchema, type MoneyString } from './expenses';

export const PaymentMethodSchema = z.enum(['CASH', 'INSTAPAY', 'BANK', 'OTHER']);
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;
export const AccountTypeSchema = z.enum(['OPERATING', 'RESERVE']);
export type AccountTypeValue = z.infer<typeof AccountTypeSchema>;
export type DuesClassValue = 'CURRENT' | 'ARREARS' | 'ADVANCE';

const PositiveMoney = MoneyStringSchema.refine((s) => /[1-9]/.test(s), 'must be greater than zero');

/**
 * Overdraft (BRD v1.1 §7): if an OUT entry would make an account negative, an ADMIN must
 * explicitly approve it with a reason. Otherwise the request is rejected with OVERDRAFT_REQUIRES_APPROVAL.
 */
const overdraftShape = {
  approveOverdraft: z.boolean().optional(),
  overdraftReason: ReasonSchema.nullish(),
};

// ---------- Collections ----------

const paymentInputShape = {
  personId: UuidSchema,
  amount: PositiveMoney,
  /** Calendar date the money was received (building timezone). Not in the future. */
  receivedDate: IsoDateSchema,
  method: PaymentMethodSchema,
  notes: OptionalText(500),
  mode: z.enum(['AUTO', 'MANUAL']),
  /** MANUAL only. */
  allocations: z.array(z.object({ monthId: UuidSchema, amount: MoneyStringSchema })).max(240).nullish(),
};

export const PaymentPreviewRequestSchema = z.object(paymentInputShape);
export type PaymentPreviewRequest = z.infer<typeof PaymentPreviewRequestSchema>;

export const CreatePaymentRequestSchema = z.object({
  ...paymentInputShape,
  /** Required when money is left unallocated while the person still owes something. */
  confirmExtraWhileOutstanding: z.boolean().optional(),
});
export type CreatePaymentRequest = z.infer<typeof CreatePaymentRequestSchema>;

export interface OutstandingMonthDto {
  monthId: string;
  year: number;
  month: number;
  isOpening: boolean;
  totalDue: MoneyString;
  paidAmount: MoneyString;
  remaining: MoneyString;
}

export interface PaymentPreviewDto {
  allocations: { monthId: string; year: number; month: number; isOpening: boolean; amount: MoneyString; classification: DuesClassValue }[];
  extra: MoneyString;
  toOperating: MoneyString;
  toReserve: MoneyString;
  extraWhileOutstanding: boolean;
  outstandingBefore: MoneyString;
  outstandingAfter: MoneyString;
}

export interface PaymentDto {
  id: string;
  receiptNumber: string;
  personId: string;
  personName: string;
  /** COLLECTION = cash received; ON_BEHALF = paid an expense for the building; CREDIT_APPLICATION = credit used. */
  kind: 'COLLECTION' | 'ON_BEHALF' | 'CREDIT_APPLICATION';
  totalAmount: MoneyString;
  extraContribution: MoneyString;
  /** Part owed back to the resident (ON_BEHALF excess). */
  creditAmount: MoneyString;
  mode: 'AUTO' | 'MANUAL';
  method: PaymentMethod;
  receivedAt: string;
  notes: string | null;
  status: 'POSTED' | 'REVERSED';
  reversalReason: string | null;
  createdByName: string | null;
  allocations: {
    monthId: string;
    year: number;
    month: number;
    isOpening: boolean;
    amount: MoneyString;
    status: 'ACTIVE' | 'VOIDED';
    origin: 'ORIGINAL' | 'REALLOCATION';
  }[];
  ledger: { account: AccountTypeValue; type: string; direction: 'IN' | 'OUT'; amount: MoneyString }[];
}

export const ReverseWithOverdraftRequestSchema = z.object({ reason: ReasonSchema, ...overdraftShape });
export type ReverseWithOverdraftRequest = z.infer<typeof ReverseWithOverdraftRequestSchema>;

// ---------- Treasury ----------

export interface AccountBalanceDto {
  accountId: string;
  accountType: AccountTypeValue;
  name: string;
  balance: MoneyString;
  openingBalance: MoneyString;
}

export interface TreasuryDto {
  accounts: AccountBalanceDto[];
  /** A reason is required for opening-balance changes once setup is completed. */
  openingReasonRequired: boolean;
}

export interface LedgerEntryDto {
  id: string;
  account: AccountTypeValue;
  type: string;
  direction: 'IN' | 'OUT';
  amount: MoneyString;
  description: string;
  occurredAt: string;
  sourceType: string;
  sourceId: string | null;
  reversed: boolean;
  isReversal: boolean;
  overdraft: boolean;
  createdByName: string | null;
}

export const LedgerQuerySchema = z.object({
  account: AccountTypeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export const ManualOperationRequestSchema = z.object({
  kind: z.enum(['DEPOSIT', 'WITHDRAWAL']),
  account: AccountTypeSchema,
  amount: PositiveMoney,
  date: IsoDateSchema,
  description: z.string().trim().min(3).max(500),
  ...overdraftShape,
});
export type ManualOperationRequest = z.infer<typeof ManualOperationRequestSchema>;

export const TransferRequestSchema = z
  .object({
    from: AccountTypeSchema,
    to: AccountTypeSchema,
    amount: PositiveMoney,
    date: IsoDateSchema,
    description: z.string().trim().min(3).max(500),
    ...overdraftShape,
  })
  .refine((v) => v.from !== v.to, { path: ['to'], message: 'must be a different account' });
export type TransferRequest = z.infer<typeof TransferRequestSchema>;

export const SetAccountOpeningRequestSchema = z.object({
  amount: MoneyStringSchema,
  reason: ReasonSchema.nullish(),
  ...overdraftShape,
});
export type SetAccountOpeningRequest = z.infer<typeof SetAccountOpeningRequestSchema>;

// ---------- Supplier payments ----------

export const ExpensePaymentRequestSchema = z
  .object({
    sources: z.array(z.object({ account: AccountTypeSchema, amount: PositiveMoney })).min(1).max(2),
    paidDate: IsoDateSchema,
    method: PaymentMethodSchema,
    notes: OptionalText(500),
    /** Required when total spending would go above the expense budget. */
    confirmOverBudget: z.boolean().optional(),
    /**
     * The RESERVE part is a loan to the expense month (approved 2026-11-04): it moves Reserve → Operating
     * and is repaid first when the month is closed. false = a final spending from the Reserve.
     */
    reserveAsLoan: z.boolean().optional(),
    ...overdraftShape,
  })
  .refine((v) => new Set(v.sources.map((s) => s.account)).size === v.sources.length, {
    path: ['sources'],
    message: 'each account at most once',
  });
export type ExpensePaymentRequest = z.infer<typeof ExpensePaymentRequestSchema>;

export interface ExpensePaymentDto {
  id: string;
  expenseId: string;
  amount: MoneyString;
  paidAt: string;
  method: PaymentMethod;
  notes: string | null;
  status: 'POSTED' | 'REVERSED';
  reversalReason: string | null;
  /** `loan` = borrowed from the Reserve for the month (repaid at closing). */
  sources: { account: AccountTypeValue; amount: MoneyString; loan?: boolean }[];
  /** RESIDENT = a resident paid it out of pocket. */
  funding: 'TREASURY' | 'RESIDENT';
  paidByPersonId: string | null;
  paidByName: string | null;
  residentPaymentId: string | null;
  residentCreditAmount: MoneyString;
}

/** The expense total is the budget residents pay; spending is recorded against it in pieces. */
export interface ExpensePaymentsDto {
  expenseId: string;
  totalAmount: MoneyString;
  /** Spent so far (posted). Same as paidAmount. */
  paidAmount: MoneyString;
  /** Budget not spent yet (0 when over budget). */
  remainingToSupplier: MoneyString;
  /** Spending above the budget (0 when within budget). */
  overBudget: MoneyString;
  paymentStatus: 'UNPAID' | 'PARTIAL' | 'PAID';
  payments: ExpensePaymentDto[];
}

/** A resident paid (part of) an expense out of pocket. */
export const OnBehalfPaymentRequestSchema = z.object({
  personId: UuidSchema,
  amount: PositiveMoney,
  paidDate: IsoDateSchema,
  notes: OptionalText(500),
  confirmOverBudget: z.boolean().optional(),
});
export type OnBehalfPaymentRequest = z.infer<typeof OnBehalfPaymentRequestSchema>;

export interface OnBehalfResultDto {
  paymentId: string;
  receiptNumber: string;
  allocations: { monthId: string; year: number; month: number; isOpening: boolean; amount: MoneyString }[];
  /** Part that exceeded the resident's dues → owed to the resident. */
  creditAmount: MoneyString;
}

// ---------- Resident credit (money the building owes a resident) ----------

export interface ResidentCreditDto {
  personId: string;
  balance: MoneyString;
  entries: {
    id: string;
    direction: 'IN' | 'OUT';
    kind: 'ON_BEHALF_EXCESS' | 'REALLOCATION' | 'REFUND' | 'APPLIED_TO_DUES' | 'REVERSAL';
    amount: MoneyString;
    description: string;
    createdAt: string;
  }[];
}

/** Use the resident's credit to pay their outstanding dues, oldest first. Defaults to as much as possible. */
export const ApplyCreditRequestSchema = z.object({
  amount: PositiveMoney.nullish(),
});
export type ApplyCreditRequest = z.infer<typeof ApplyCreditRequestSchema>;

/** Pay the credit back to the resident in cash (treasury OUT). */
export const RefundCreditRequestSchema = z.object({
  amount: PositiveMoney,
  account: AccountTypeSchema,
  date: IsoDateSchema,
  notes: OptionalText(500),
  ...overdraftShape,
});
export type RefundCreditRequest = z.infer<typeof RefundCreditRequestSchema>;

// ---------- Re-allocation (overpayment after a due decreases) ----------

export interface ReallocationDto {
  personId: string;
  personName: string;
  moves: {
    paymentId: string;
    receiptNumber: string;
    from: { year: number; month: number; isOpening: boolean };
    /** null = became an extra contribution (Reserve) */
    to: { year: number; month: number; isOpening: boolean } | null;
    amount: MoneyString;
  }[];
}
