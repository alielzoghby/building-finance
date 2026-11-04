import { z } from 'zod';

export const Roles = ['ADMIN', 'ACCOUNTANT', 'VIEWER'] as const;
export type Role = (typeof Roles)[number];
export const RoleSchema = z.enum(Roles);

export const ActiveStatuses = ['ACTIVE', 'INACTIVE'] as const;
export type ActiveStatus = (typeof ActiveStatuses)[number];
export const ActiveStatusSchema = z.enum(ActiveStatuses);

export const UuidSchema = z.uuid();

/** Calendar date "YYYY-MM-DD" (no time, no timezone). */
export const IsoDateSchema = z.iso.date();

export const RequiredText = (max = 200) => z.string().trim().min(1).max(max);
export const OptionalText = (max = 2000) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullish();

export const PhoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9\s-]{6,20}$/, 'invalid phone')
  .transform((v) => v.replace(/[\s-]/g, ''));

/** Reason is mandatory for status changes and financial corrections. */
export const ReasonSchema = z.string().trim().min(3).max(1000);

export const PaginationQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: ActiveStatusSchema.optional(),
});
