import { z } from 'zod';
import { OptionalText, ReasonSchema } from './common';
import { MoneyStringSchema, type MoneyString } from './expenses';

/** Why a month cannot be closed yet. */
export type ClosingBlocker =
  | 'NOT_READY' // month must be READY
  | 'NOT_ENDED' // the month's last day has not passed yet
  | 'PREVIOUS_NOT_CLOSED' // months close in order
  | 'HAS_DRAFTS'; // drafts must be approved or cancelled first

export interface ClosingFiguresDto {
  operatingOpeningBalance: MoneyString;
  /** Operating balance at the end of the month (before the surplus/deficit decision). */
  operatingBalanceAtMonthEnd: MoneyString;
  reserveOpeningBalance: MoneyString;
  reserveBalanceAtMonthEnd: MoneyString;
  totalExpensesApproved: MoneyString;
  totalExpensesSpent: MoneyString;
  /** Unspent budget — a saving that is part of the surplus. */
  budgetSavings: MoneyString;
  overBudget: MoneyString;
  totalDues: MoneyString;
  currentMonthCollections: MoneyString;
  arrearsCollections: MoneyString;
  extraContributions: MoneyString;
  outstandingResidentDues: MoneyString;
  /** Borrowed from the Reserve for this month (net of reversals) — "available" = collections + this. */
  reserveLoans: MoneyString;
  /** Repaid to the Reserve at closing, before any surplus (automatic). */
  reserveLoanRepayment: MoneyString;
  /** The part of the loan that could not be repaid — covered by the Reserve (no debt is carried). */
  reserveLoanCovered: MoneyString;
  /** What is left after the loan repayment: max(0, operating at month end, never more than Operating now) − repayment. */
  transferableSurplus: MoneyString;
  /** max(0, −operating balance at month end). */
  deficit: MoneyString;
}

export interface ClosingPreviewDto {
  monthId: string;
  year: number;
  month: number;
  status: string;
  canClose: boolean;
  blockers: ClosingBlocker[];
  figures: ClosingFiguresDto;
  operatingNow: MoneyString;
  reserveNow: MoneyString;
  expenses: { expenseId: string; name: string; budget: MoneyString; spent: MoneyString; saving: MoneyString; over: MoneyString }[];
}

/** ADMIN decision at closing: how much surplus to move to Reserve / how much deficit to cover from Reserve. */
export const CloseMonthRequestSchema = z.object({
  surplusTransfer: MoneyStringSchema,
  deficitCover: MoneyStringSchema,
  notes: OptionalText(1000),
  approveOverdraft: z.boolean().optional(),
  overdraftReason: ReasonSchema.nullish(),
});
export type CloseMonthRequest = z.infer<typeof CloseMonthRequestSchema>;

export interface ClosureDto {
  monthId: string;
  year: number;
  month: number;
  figures: ClosingFiguresDto;
  operatingClosingBalance: MoneyString;
  reserveClosingBalance: MoneyString;
  surplusTransferred: MoneyString;
  deficitCovered: MoneyString;
  surplusDecision: 'APPROVED' | 'PARTIAL' | 'REJECTED' | 'NOT_APPLICABLE';
  deficitDecision: 'COVERED' | 'PARTIAL' | 'NOT_COVERED' | 'NOT_APPLICABLE';
  notes: string | null;
  closedAt: string;
  closedByName: string | null;
  persons: { personId: string; personName: string; totalDue: MoneyString; paidAmount: MoneyString; remainingAmount: MoneyString }[];
}
