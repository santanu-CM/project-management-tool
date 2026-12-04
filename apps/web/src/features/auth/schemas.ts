import { z } from "zod";

const emailSchema = z
  .string()
  .trim()
  .min(1, "emailRequired")
  .email("emailInvalid")
  .transform((value) => value.toLowerCase());

const newPasswordSchema = z.string().min(10, "passwordMin").max(128, "passwordMax");

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "passwordRequired").max(128),
});

export const forgotPasswordSchema = z.object({
  email: emailSchema,
});

export const resetPasswordSchema = z
  .object({
    password: newPasswordSchema,
    confirmPassword: z.string().min(1, "passwordRequired"),
  })
  .refine((value) => value.password === value.confirmPassword, {
    message: "passwordMismatch",
    path: ["confirmPassword"],
  });

export const inviteAcceptSchema = z
  .object({
    name: z.string().trim().min(1, "nameRequired").max(120),
    password: newPasswordSchema,
    confirmPassword: z.string().min(1, "passwordRequired"),
  })
  .refine((value) => value.password === value.confirmPassword, {
    message: "passwordMismatch",
    path: ["confirmPassword"],
  });

export type LoginValues = z.infer<typeof loginSchema>;
export type ForgotPasswordValues = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordValues = z.infer<typeof resetPasswordSchema>;
export type InviteAcceptValues = z.infer<typeof inviteAcceptSchema>;
