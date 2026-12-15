import { z } from 'zod';
import type { UserRole } from './enums';

export const loginRequestSchema = z
  .object({
    email: z.string().min(1).max(254),
    password: z.string().min(1).max(128),
    totp: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
    recoveryCode: z.string().min(8).max(64).optional(),
  })
  .strict();

export const mfaPasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
  })
  .strict();

export const mfaConfirmSchema = z
  .object({
    code: z.string().regex(/^\d{6}$/),
  })
  .strict();

export const mfaDisableSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    code: z.string().min(6).max(64),
  })
  .strict();

export type LoginRequest = z.infer<typeof loginRequestSchema>;

export interface SafeUserProfile {
  id: string;
  lastName?: string;
  firstName?: string;
  middleName?: string | null;
  fullName: string;
  email: string;
  role: UserRole;
  roleLabel: string;
  csrfToken: string;
  mustChangePassword: boolean;
  mustCompleteProfile?: boolean;
}

export const changePasswordRequestSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: z.string().min(1).max(128),
  })
  .strict();

export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

export interface CapabilitiesResponse {
  role: UserRole;
  roleLabel: string;
  capabilities: string[];
  capabilityLabels: Record<string, string>;
}
