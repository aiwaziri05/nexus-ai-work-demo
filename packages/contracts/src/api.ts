import { z } from 'zod';
import { DOMAIN_CATEGORIES } from './capabilities.js';

export const uuidSchema = z.string().uuid();

export const createTenantSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/, 'slug must contain lowercase alphanumeric characters and hyphens only'),
  name: z.string().trim().min(2).max(120),
  industry: z.enum(['HOTEL', 'CLINIC', 'LOGISTICS', 'REAL_ESTATE']).default('HOTEL'),
  timezone: z.string().trim().min(2).max(64).default('Africa/Lagos'),
  retentionPolicy: z
    .object({
      transcriptTtlDays: z.number().int().min(1).max(365).default(30),
      auditRetentionDays: z.number().int().min(30).max(2555).default(365),
    })
    .optional(),
});

export type CreateTenantInput = z.infer<typeof createTenantSchema>;

export const createIntegrationSchema = z.object({
  domain: z.enum(DOMAIN_CATEGORIES).default('hotel'),
  vendorKey: z.string().trim().min(2).max(64),
  readOnlyMode: z.boolean().default(true),
  enabledCapabilities: z.array(z.string().trim().min(1)).default([]),
  vendorConfig: z.record(z.string(), z.unknown()).default({}),
  webhookSigningSecret: z.string().trim().min(16).max(256).optional(),
});

export type CreateIntegrationInput = z.infer<typeof createIntegrationSchema>;

export const updateIntegrationSchema = z.object({
  status: z.enum(['ACTIVE', 'PAUSED', 'DISABLED']).optional(),
  readOnlyMode: z.boolean().optional(),
  enabledCapabilities: z.array(z.string().trim().min(1)).optional(),
  vendorConfig: z.record(z.string(), z.unknown()).optional(),
});

export type UpdateIntegrationInput = z.infer<typeof updateIntegrationSchema>;

export const upsertCredentialSchema = z.object({
  authType: z.enum(['API_KEY', 'BEARER_TOKEN', 'CLIENT_ACCESS_TOKENS', 'OAUTH2']).default('API_KEY'),
  payload: z.record(z.string(), z.unknown()).refine((obj) => Object.keys(obj).length > 0, {
    message: 'Credential payload cannot be empty',
  }),
  expiresAt: z.string().datetime().optional(),
});

export type UpsertCredentialInput = z.infer<typeof upsertCredentialSchema>;

export const executeOperationBodySchema = z.object({
  integrationId: z.string().uuid().optional(),
  payload: z.record(z.string(), z.unknown()),
});

export type ExecuteOperationBody = z.infer<typeof executeOperationBodySchema>;

export const issueTenantTokenSchema = z.object({
  role: z.enum(['TENANT_SERVICE', 'TENANT_OPERATOR']).default('TENANT_SERVICE'),
  subject: z.string().trim().min(2).max(120).default('voice-worker'),
  ttlSeconds: z.number().int().min(60).max(3600).default(900),
});

export type IssueTenantTokenInput = z.infer<typeof issueTenantTokenSchema>;
