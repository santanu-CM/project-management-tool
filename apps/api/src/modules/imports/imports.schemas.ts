import { z } from "zod";
import {
  ALLOWED_IMPORT_CONTENT_TYPES,
  IMPORT_SOURCE_TEAM_MEMBERS_CSV,
  MAX_IMPORT_BYTES,
} from "./imports.constants.js";

export const orgParamsSchema = z.object({
  orgId: z.string().uuid(),
});

export const batchParamsSchema = orgParamsSchema.extend({
  batchId: z.string().uuid(),
});

export const uploadUrlBodySchema = z
  .object({
    filename: z.string().trim().min(1).max(255),
    contentType: z.enum(ALLOWED_IMPORT_CONTENT_TYPES),
    byteSize: z.number().int().min(1).max(MAX_IMPORT_BYTES),
    source: z.literal(IMPORT_SOURCE_TEAM_MEMBERS_CSV),
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const mappingSchema = z
  .object({
    email: z.string().trim().min(1).max(255),
    name: z.string().trim().min(1).max(255).optional(),
    role: z.string().trim().min(1).max(255).optional(),
  })
  .strict();

export const previewBodySchema = z
  .object({
    mapping: mappingSchema,
    orgId: z.string().uuid().optional(),
  })
  .strict();

export const confirmBodySchema = z
  .object({
    mapping: mappingSchema,
    orgId: z.string().uuid().optional(),
  })
  .strict();
