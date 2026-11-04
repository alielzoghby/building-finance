import { z } from 'zod';
import { RequiredText, RoleSchema, type Role } from './common';

export const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email());

export const PasswordSchema = z.string().min(8).max(128);

export const LoginRequestSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const ChangePasswordRequestSchema = z
  .object({ currentPassword: z.string().min(1).max(128), newPassword: PasswordSchema })
  .refine((v) => v.currentPassword !== v.newPassword, { path: ['newPassword'], message: 'must differ from the current password' });
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;

export interface BackupRunDto {
  id: string;
  kind: 'AUTO' | 'MANUAL';
  sizeBytes: number;
  createdAt: string;
  createdByName: string | null;
}

export interface BackupStatusDto {
  runs: BackupRunDto[];
  lastBackupAt: string | null;
  /** No backup in the last 7 days. */
  overdue: boolean;
  /** The daily automatic backup is configured on the server (R2 bucket bound). */
  autoEnabled: boolean;
}

export const RefreshRequestSchema = z.object({
  refreshToken: z.string().min(20).max(200),
});
export type RefreshRequest = z.infer<typeof RefreshRequestSchema>;

export interface AuthUser {
  id: string;
  buildingId: string;
  fullName: string;
  email: string;
  role: Role;
}

export interface AuthTokensResponse {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  user: AuthUser;
}

/** One-time setup: creates the building and the first ADMIN. Requires the bootstrap token header. */
export const BootstrapRequestSchema = z.object({
  building: z.object({
    name: RequiredText(),
    address: z.string().trim().max(500).nullish(),
    floorsCount: z.int().positive().max(200).nullish(),
    /** First accounting month. Optional: defaults to the first day of the current month (building timezone). */
    systemStartDate: z.iso
      .date()
      .refine((d) => d.endsWith('-01'), { message: 'system start date must be the first day of a month' })
      .optional(),
  }),
  admin: z.object({
    fullName: RequiredText(),
    email: EmailSchema,
    password: PasswordSchema,
  }),
});
export type BootstrapRequest = z.infer<typeof BootstrapRequestSchema>;

export const CreateUserRequestSchema = z.object({
  fullName: RequiredText(),
  email: EmailSchema,
  password: PasswordSchema,
  role: RoleSchema,
});
export type CreateUserRequest = z.infer<typeof CreateUserRequestSchema>;

export const UpdateUserRequestSchema = z
  .object({
    fullName: RequiredText().optional(),
    role: RoleSchema.optional(),
    isActive: z.boolean().optional(),
    password: PasswordSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'nothing to update' });
export type UpdateUserRequest = z.infer<typeof UpdateUserRequestSchema>;

export interface UserDto {
  id: string;
  fullName: string;
  email: string;
  role: Role;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}
