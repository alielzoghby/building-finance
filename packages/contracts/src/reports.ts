import { z } from 'zod';
import { IsoDateSchema } from './common';
import type { MoneyString } from './expenses';

export interface DashboardDto {
  balances: { operating: MoneyString; reserve: MoneyString };
  /** The month of today's date if it exists, otherwise the latest month that is not closed. */
  currentMonth: null | {
    monthId: string;
    year: number;
    month: number;
    status: string;
    totalDue: MoneyString;
    collected: MoneyString;
    remaining: MoneyString;
    budget: MoneyString;
    spent: MoneyString;
    drafts: number;
  };
  /** All residents, all months (opening balance included). */
  totalOutstanding: MoneyString;
  topDebtors: { personId: string; personName: string; outstanding: MoneyString; months: number }[];
  /** Every active resident (with apartments or dues), with what they owe now. */
  residents: { personId: string; personName: string; apartments: string[]; outstanding: MoneyString }[];
  residentCreditsTotal: MoneyString;
  recentPayments: { id: string; receiptNumber: string; personName: string; amount: MoneyString; receivedAt: string; kind: string; status: string }[];
  lastClosure: null | { monthId: string; year: number; month: number; surplus: MoneyString; transferred: MoneyString; deficit: MoneyString; covered: MoneyString };
  /** backupOverdue: no backup (automatic or manual) in the last 7 days. */
  alerts: { drafts: number; negativeAccounts: ('OPERATING' | 'RESERVE')[]; monthsReady: number; backupOverdue: boolean };
}

export interface ArrearsReportDto {
  total: MoneyString;
  persons: {
    personId: string;
    personName: string;
    phone: string | null;
    outstanding: MoneyString;
    months: { monthId: string; year: number; month: number; isOpening: boolean; remaining: MoneyString }[];
  }[];
}

export const AnnualReportQuerySchema = z.object({ year: z.coerce.number().int().min(2000).max(2100) });

export interface AnnualReportDto {
  year: number;
  months: {
    monthId: string;
    month: number;
    status: string;
    totalDues: MoneyString;
    /** Paid so far towards this month's dues (including late payments). */
    collected: MoneyString;
    outstanding: MoneyString;
    expensesApproved: MoneyString;
    spent: MoneyString;
    operatingAtMonthEnd: MoneyString;
    reserveAtMonthEnd: MoneyString;
    surplusTransferred: MoneyString | null;
    deficitCovered: MoneyString | null;
  }[];
  totals: { totalDues: MoneyString; collected: MoneyString; outstanding: MoneyString; expensesApproved: MoneyString; spent: MoneyString; extraContributions: MoneyString };
}

export const TreasuryReportQuerySchema = z
  .object({ from: IsoDateSchema, to: IsoDateSchema })
  .refine((v) => v.from <= v.to, { path: ['to'], message: 'must be on or after from' });

export interface TreasuryReportDto {
  from: string;
  to: string;
  accounts: {
    account: 'OPERATING' | 'RESERVE';
    opening: MoneyString;
    inflows: { type: string; amount: MoneyString }[];
    outflows: { type: string; amount: MoneyString }[];
    totalIn: MoneyString;
    totalOut: MoneyString;
    closing: MoneyString;
  }[];
}
