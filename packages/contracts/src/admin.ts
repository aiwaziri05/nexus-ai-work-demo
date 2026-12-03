import { z } from 'zod';

export const adminRoleSchema = z.enum([
  'SUPER_ADMIN',
  'FDE_ENGINEER',
  'OPS_SUPPORT',
  'FINANCE_VIEWER',
]);
export type AdminRoleValue = z.infer<typeof adminRoleSchema>;

export const adminLoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(8).max(128),
  mfaCode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'MFA code must be a 6-digit code'),
});
export type AdminLoginInput = z.infer<typeof adminLoginSchema>;

export const createAdminUserSchema = z.object({
  email: z.string().trim().email(),
  name: z.string().trim().min(2).max(120),
  role: adminRoleSchema,
  password: z.string().min(10).max(128),
  mfaEnabled: z.boolean().default(true),
});
export type CreateAdminUserInput = z.infer<typeof createAdminUserSchema>;

export const updateTenantSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  status: z.enum(['ONBOARDING', 'ACTIVE', 'SUSPENDED', 'OFFBOARDED']).optional(),
  timezone: z.string().trim().min(2).max(64).optional(),
  retentionPolicy: z
    .object({
      transcriptTtlDays: z.number().int().min(1).max(365).default(30),
      auditRetentionDays: z.number().int().min(30).max(2555).default(365),
    })
    .optional(),
});
export type UpdateTenantInput = z.infer<typeof updateTenantSchema>;

export const subscriptionPlanCodeSchema = z.enum(['PILOT', 'STARTER', 'GROWTH', 'ENTERPRISE']);
export const subscriptionStatusSchema = z.enum(['TRIAL', 'ACTIVE', 'PAST_DUE', 'CANCELLED']);

export const upsertSubscriptionSchema = z.object({
  planCode: subscriptionPlanCodeSchema,
  status: subscriptionStatusSchema.default('ACTIVE'),
  monthlyFeeUsdCents: z.number().int().min(0).max(100_000_000),
  monthlyMinuteQuota: z.number().int().min(50).max(1_000_000),
  externalBillingId: z.string().trim().max(120).optional(),
  currentPeriodEnd: z.string().datetime().optional(),
});
export type UpsertSubscriptionInput = z.infer<typeof upsertSubscriptionSchema>;

export const adminCallsQuerySchema = z.object({
  tenantId: z.string().uuid().optional(),
  status: z.string().trim().optional(),
  outcomeTag: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type AdminCallsQuery = z.infer<typeof adminCallsQuerySchema>;

export const adminAuditLogQuerySchema = z.object({
  tenantId: z.string().uuid().optional(),
  correlationId: z.string().trim().optional(),
  outcome: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type AdminAuditLogQuery = z.infer<typeof adminAuditLogQuerySchema>;
