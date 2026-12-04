import { z } from "zod";

const emailSchema = z.string().trim().email().toLowerCase();
const passwordSchema = z.string().min(10).max(128);

export const loginBodySchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});

export const refreshBodySchema = z.object({
  refreshToken: z.string().min(1),
});

export const logoutBodySchema = z.object({
  refreshToken: z.string().min(1),
});

export const passwordResetRequestBodySchema = z.object({
  email: emailSchema,
});

export const passwordResetConfirmBodySchema = z.object({
  token: z.string().min(1),
  password: passwordSchema,
});

export type LoginBody = z.infer<typeof loginBodySchema>;
export type RefreshBody = z.infer<typeof refreshBodySchema>;
export type LogoutBody = z.infer<typeof logoutBodySchema>;
export type PasswordResetRequestBody = z.infer<typeof passwordResetRequestBodySchema>;
export type PasswordResetConfirmBody = z.infer<typeof passwordResetConfirmBodySchema>;
