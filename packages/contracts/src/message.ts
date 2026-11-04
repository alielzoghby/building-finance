import { z } from 'zod';
import { UuidSchema } from './common';
import { MoneyStringSchema } from './expenses';

/** How a recurring expense appears in the monthly WhatsApp message (message text only — never the accounting). */
export const MessageLineSettingSchema = z.object({
  /** Shorter name for the message, e.g. "كهرباء". */
  label: z.string().trim().max(60).nullish(),
  /** In the spending list: the amount spent, the name only, or not shown. */
  spendingDisplay: z.enum(['SPENT', 'NAME_ONLY', 'HIDDEN']),
  /** Added after the line, e.g. "(مره واحده)". */
  note: z.string().trim().max(80).nullish(),
  /** In the dues section: the per-apartment amount from the real dues, or a fixed amount for the message. */
  perApartment: z.enum(['FROM_DUES', 'FIXED']),
  fixedAmount: MoneyStringSchema.nullish(),
});
export type MessageLineSetting = z.infer<typeof MessageLineSettingSchema>;

export const MessageSettingsSchema = z.object({
  greeting: z.string().trim().max(300),
  /** Keyed by recurring template id. */
  lines: z.record(UuidSchema, MessageLineSettingSchema),
  footer: z.string().trim().max(300).nullish(),
});
export type MessageSettings = z.infer<typeof MessageSettingsSchema>;

export const DEFAULT_MESSAGE_SETTINGS: MessageSettings = {
  greeting: 'السلام عليكم\nمساء الخير',
  lines: {},
  footer: null,
};

export const MonthlyMessageQuerySchema = z.object({
  /** Month whose actual spending is listed (default: the month before `duesMonthId`). */
  spendMonthId: UuidSchema.optional(),
  /** Month whose dues are requested. */
  duesMonthId: UuidSchema,
});

export interface MonthlyMessageDto {
  text: string;
  spendMonth: { id: string; year: number; month: number } | null;
  duesMonth: { id: string; year: number; month: number };
  /** Recurring expenses that can be configured (for the settings screen). */
  templates: { templateId: string; name: string }[];
}
