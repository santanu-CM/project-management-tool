import { z } from "zod";
import { timeZoneSchema } from "../../lib/timezone.js";

const emailSchema = z.string().trim().email().toLowerCase();
const passwordSchema = z.string().min(10).max(128);
const nameSchema = z.string().trim().min(1).max(120);
const orgRoleSchema = z.enum(["admin", "manager", "member", "client"]);

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 100;
/** Safety cap for CSV export - never silently truncate. */
export const MAX_MEMBER_EXPORT_ROWS = 10_000;

export const listMembersQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
  offset: z.coerce.number().int().min(0).default(0),
  q: z.string().trim().max(200).optional().default(""),
});

export const listInvitesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
  offset: z.coerce.number().int().min(0).default(0),
  q: z.string().trim().max(200).optional().default(""),
  status: z.enum(["pending", "accepted", "expired", "revoked"]).optional(),
});

export const exportMembersQuerySchema = z.object({
  q: z.string().trim().max(200).optional().default(""),
});

export const createPlatformOrgBodySchema = z.object({
  name: nameSchema,
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must be lowercase letters, numbers, and hyphens"),
  adminEmail: emailSchema,
  adminName: nameSchema,
});

export const createOrgInviteBodySchema = z
  .object({
    email: emailSchema,
    role: orgRoleSchema,
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const acceptInviteBodySchema = z
  .object({
    token: z.string().min(1),
    name: nameSchema,
    password: passwordSchema,
    /** Browser-detected IANA zone; applied only when the invite creates a new user. */
    timezone: timeZoneSchema.optional(),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const setMemberDisabledBodySchema = z
  .object({
    disabled: z.boolean(),
  })
  .strict();

export type CreatePlatformOrgBody = z.infer<typeof createPlatformOrgBodySchema>;
export type CreateOrgInviteBody = z.infer<typeof createOrgInviteBodySchema>;
export type AcceptInviteBody = z.infer<typeof acceptInviteBodySchema>;
export type SetMemberDisabledBody = z.infer<typeof setMemberDisabledBodySchema>;
export type ListMembersQuery = z.infer<typeof listMembersQuerySchema>;
export type ListInvitesQuery = z.infer<typeof listInvitesQuerySchema>;
export type ExportMembersQuery = z.infer<typeof exportMembersQuerySchema>;
