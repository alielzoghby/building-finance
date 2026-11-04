import { z } from 'zod';
import {
  ActiveStatusSchema,
  IsoDateSchema,
  OptionalText,
  PhoneSchema,
  ReasonSchema,
  RequiredText,
  UuidSchema,
  type ActiveStatus,
} from './common';
import type { ReallocationDto } from './payments';

// ---------- Building ----------

export const UpdateBuildingRequestSchema = z
  .object({
    name: RequiredText().optional(),
    address: OptionalText(500),
    floorsCount: z.int().positive().max(200).nullish(),
    /** Only while no accounting month exists. */
    systemStartDate: IsoDateSchema.refine((d) => d.endsWith('-01'), { message: 'must be the first day of a month' }).optional(),
    /** A vacant apartment taken on or before this day counts for that month (1 = day 1 only). */
    lateJoinCutoffDay: z.int().min(1).max(28).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'nothing to update' });
export type UpdateBuildingRequest = z.infer<typeof UpdateBuildingRequestSchema>;

export type SetupStatus = 'IN_SETUP' | 'COMPLETED';

export interface BuildingDto {
  id: string;
  name: string;
  address: string | null;
  floorsCount: number | null;
  currency: string;
  timezone: string;
  systemStartDate: string;
  setupStatus: SetupStatus;
  lateJoinCutoffDay: number;
}

// ---------- Late responsibility for a vacant apartment (approved 2026-11-04) ----------

export interface LateJoinDto {
  /** The apartment was vacant on day 1 and got a responsible person within the cutoff of an open month. */
  applicable: boolean;
  /** Some suggested expenses do not include the apartment yet. */
  pending: boolean;
  cutoffDay: number;
  month: { id: string; year: number; month: number; status: string } | null;
  person: { id: string; name: string } | null;
  apartment: { id: string; number: string };
  expenses: { expenseId: string; name: string; status: 'DRAFT' | 'APPROVED'; included: boolean; suggested: boolean }[];
  templates: { templateId: string; name: string; included: boolean; suggested: boolean }[];
}

export const LateJoinApplyRequestSchema = z.object({
  expenseIds: z.array(UuidSchema).max(200),
  templateIds: z.array(UuidSchema).max(200),
});
export type LateJoinApplyRequest = z.infer<typeof LateJoinApplyRequestSchema>;

export interface LateJoinResultDto {
  dryRun: boolean;
  /** Month dues per person before → after (only persons whose due changed). */
  changes: { personId: string; personName: string; before: string; after: string }[];
  /** Residents who had already paid more than their new due: the excess is moved (oldest arrears, else extra contribution). */
  reallocations: ReallocationDto[];
}

// ---------- Setup mode ----------

export interface SetupStateDto {
  status: SetupStatus;
  completedAt: string | null;
  /** Setup can be reopened only while no accounting month exists. */
  canReopen: boolean;
  systemStartDate: string;
  /** The start month can be changed only while no accounting month exists. */
  canChangeStartDate: boolean;
  checklist: {
    persons: number;
    apartments: number;
    apartmentsWithoutResponsible: string[];
    personsWithoutApartments: string[];
    templates: number;
  };
}

/** Setup mode only: rewrite an assignment freely. */
export const UpdateAssignmentRequestSchema = z
  .object({
    personId: UuidSchema,
    validFrom: IsoDateSchema,
    validTo: IsoDateSchema.nullable(),
  })
  .refine((v) => v.validTo === null || v.validTo >= v.validFrom, {
    path: ['validTo'],
    message: 'must be on or after validFrom',
  });
export type UpdateAssignmentRequest = z.infer<typeof UpdateAssignmentRequestSchema>;

// ---------- Persons ----------

export const CreatePersonRequestSchema = z.object({
  fullName: RequiredText(),
  phone: PhoneSchema.nullish(),
  notes: OptionalText(),
});
export type CreatePersonRequest = z.infer<typeof CreatePersonRequestSchema>;

export const UpdatePersonRequestSchema = z
  .object({
    fullName: RequiredText().optional(),
    phone: PhoneSchema.nullish(),
    notes: OptionalText(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'nothing to update' });
export type UpdatePersonRequest = z.infer<typeof UpdatePersonRequestSchema>;

export const ChangeStatusRequestSchema = z.object({
  status: ActiveStatusSchema,
  reason: ReasonSchema,
});
export type ChangeStatusRequest = z.infer<typeof ChangeStatusRequestSchema>;

export interface PersonApartmentRef {
  apartmentId: string;
  apartmentNumber: string;
  floorNumber: number;
  validFrom: string;
  validTo: string | null;
}

export interface PersonDto {
  id: string;
  fullName: string;
  phone: string | null;
  notes: string | null;
  status: ActiveStatus;
  createdAt: string;
  /** Apartments with an assignment covering today (building timezone). */
  currentApartments: PersonApartmentRef[];
}

// ---------- Apartments ----------

export const CreateApartmentRequestSchema = z.object({
  apartmentNumber: z.string().trim().min(1).max(20),
  floorNumber: z.int().min(-5).max(200),
  sortOrder: z.int().min(0).max(1_000_000).optional(),
  initialAssignment: z
    .object({
      personId: UuidSchema,
      validFrom: IsoDateSchema,
    })
    .optional(),
});
export type CreateApartmentRequest = z.infer<typeof CreateApartmentRequestSchema>;

export const UpdateApartmentRequestSchema = z
  .object({
    apartmentNumber: z.string().trim().min(1).max(20).optional(),
    floorNumber: z.int().min(-5).max(200).optional(),
    sortOrder: z.int().min(0).max(1_000_000).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'nothing to update' });
export type UpdateApartmentRequest = z.infer<typeof UpdateApartmentRequestSchema>;

export interface AssignmentDto {
  id: string;
  apartmentId: string;
  personId: string;
  personName: string;
  validFrom: string;
  validTo: string | null;
  createdAt: string;
}

export interface ApartmentDto {
  id: string;
  apartmentNumber: string;
  floorNumber: number;
  sortOrder: number;
  status: ActiveStatus;
  createdAt: string;
  /** Assignment covering today (building timezone), if any. */
  currentAssignment: AssignmentDto | null;
}

export interface ApartmentDetailsDto extends ApartmentDto {
  /** Full history, newest first. */
  assignments: AssignmentDto[];
}

/** Bulk create: floors × apartments per floor. All-or-nothing; existing numbers are rejected. */
export const BulkCreateApartmentsRequestSchema = z.object({
  floors: z.int().min(1).max(200),
  perFloor: z.int().min(1).max(50),
  startFloor: z.int().min(0).max(200),
  numbering: z.enum(['SEQUENTIAL', 'FLOOR_BASED']),
  startNumber: z.int().min(1).max(100_000).optional(),
});
export type BulkCreateApartmentsRequest = z.infer<typeof BulkCreateApartmentsRequestSchema>;

export interface BulkCreateApartmentsResultDto {
  created: number;
  apartmentNumbers: string[];
}

// ---------- Assignments ----------

/** Assign a responsible person to an apartment that has no open assignment. */
export const AssignApartmentRequestSchema = z.object({
  personId: UuidSchema,
  validFrom: IsoDateSchema,
});
export type AssignApartmentRequest = z.infer<typeof AssignApartmentRequestSchema>;

/**
 * Change responsible person: closes the current open assignment on (effectiveFrom - 1 day)
 * and opens a new one from effectiveFrom. Done atomically.
 */
export const ChangeResponsibleRequestSchema = z.object({
  personId: UuidSchema,
  effectiveFrom: IsoDateSchema,
  reason: ReasonSchema,
});
export type ChangeResponsibleRequest = z.infer<typeof ChangeResponsibleRequestSchema>;

/** End the open assignment (apartment becomes vacant after validTo). */
export const EndAssignmentRequestSchema = z.object({
  validTo: IsoDateSchema,
  reason: ReasonSchema,
});
export type EndAssignmentRequest = z.infer<typeof EndAssignmentRequestSchema>;
