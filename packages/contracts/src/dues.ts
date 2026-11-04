import { z } from 'zod';
import { ReasonSchema, UuidSchema } from './common';
import { MoneyStringSchema, type MoneyString } from './expenses';

/** Signed money: "-150.00" decreases the due, "200" increases it. Never zero. */
export const SignedMoneyStringSchema = z
  .string()
  .trim()
  .regex(/^-?\d{1,10}(\.\d{1,2})?$/, 'invalid amount')
  .refine((s) => /[1-9]/.test(s), 'amount cannot be zero');

export const CreateAdjustmentRequestSchema = z.object({
  personId: UuidSchema,
  monthId: UuidSchema,
  amount: SignedMoneyStringSchema,
  kind: z.enum(['CORRECTION', 'OTHER']),
  reason: ReasonSchema,
  /** For corrections of a closed month posted to the current month. */
  referenceMonthId: UuidSchema.nullish(),
  approveOverdraft: z.boolean().optional(),
  overdraftReason: ReasonSchema.nullish(),
});
export type CreateAdjustmentRequest = z.infer<typeof CreateAdjustmentRequestSchema>;

/**
 * Set a person's opening balance (arrears from before the system) to `amount`.
 * The server posts the difference as a new OPENING adjustment. A reason is required after setup.
 */
export const SetOpeningBalanceRequestSchema = z.object({
  amount: MoneyStringSchema,
  reason: ReasonSchema.nullish(),
  approveOverdraft: z.boolean().optional(),
  overdraftReason: ReasonSchema.nullish(),
});
export type SetOpeningBalanceRequest = z.infer<typeof SetOpeningBalanceRequestSchema>;

export interface AdjustmentDto {
  id: string;
  personId: string;
  personName: string;
  monthId: string;
  monthYear: number;
  monthNumber: number;
  periodType: 'OPENING' | 'REGULAR';
  referenceMonth: { year: number; month: number } | null;
  kind: 'OPENING' | 'CORRECTION' | 'OTHER';
  amount: MoneyString;
  reason: string;
  status: 'POSTED' | 'REVERSED';
  reversalReason: string | null;
  createdAt: string;
}

export interface PersonMonthDuesDto {
  personId: string;
  personName: string;
  expenseAmount: MoneyString;
  adjustmentAmount: MoneyString;
  totalDue: MoneyString;
  paidAmount: MoneyString;
  remainingAmount: MoneyString;
}

export interface MonthDuesDto {
  monthId: string;
  totals: { totalDue: MoneyString; paidAmount: MoneyString; remainingAmount: MoneyString };
  persons: PersonMonthDuesDto[];
}

export interface StatementMonthDto {
  monthId: string;
  year: number;
  month: number;
  periodType: 'OPENING' | 'REGULAR';
  monthStatus: string;
  expenseAmount: MoneyString;
  adjustmentAmount: MoneyString;
  totalDue: MoneyString;
  paidAmount: MoneyString;
  remainingAmount: MoneyString;
  expenses: { expenseId: string; name: string; apartmentCount: number; amount: MoneyString }[];
  adjustments: AdjustmentDto[];
}

export interface PersonStatementDto {
  personId: string;
  personName: string;
  summary: {
    totalDue: MoneyString;
    totalPaid: MoneyString;
    outstanding: MoneyString;
    /** Extra contributions belong to the building (never a credit balance). */
    extraContributions: MoneyString;
    openingBalance: MoneyString;
    /** Money the building owes this resident (from expenses they paid out of pocket). */
    residentCredit: MoneyString;
  };
  /** Oldest first. */
  months: StatementMonthDto[];
  /** Newest first. */
  payments: {
    id: string;
    receiptNumber: string;
    kind: 'COLLECTION' | 'ON_BEHALF' | 'CREDIT_APPLICATION';
    receivedAt: string;
    totalAmount: MoneyString;
    extraContribution: MoneyString;
    creditAmount: MoneyString;
    method: string;
    status: 'POSTED' | 'REVERSED';
    allocations: { year: number; month: number; isOpening: boolean; amount: MoneyString }[];
  }[];
}

export interface OpeningBalanceDto {
  personId: string;
  personName: string;
  status: 'ACTIVE' | 'INACTIVE';
  amount: MoneyString;
}

export interface OpeningBalancesDto {
  /** Opening period, e.g. October 2026 for a system starting November 2026. */
  period: { year: number; month: number };
  /** A reason is required for changes once setup is completed. */
  reasonRequired: boolean;
  total: MoneyString;
  persons: OpeningBalanceDto[];
}
