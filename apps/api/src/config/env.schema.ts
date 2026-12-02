import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1).default('pglite://memory'),
  REDIS_URL: z.string().optional(),
  ADMIN_API_KEY: z
    .string()
    .min(16)
    .default('dev-admin-api-key-change-me-32-bytes-minimum'),
  SERVICE_JWT_SECRET: z
    .string()
    .min(32)
    .default('dev-service-jwt-secret-must-be-at-least-32-bytes-long'),
  KMS_PROVIDER: z.enum(['local', 'aws']).default('local'),
  LOCAL_KMS_MASTER_KEY_BASE64: z
    .string()
    .min(32)
    .default('MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY='),
  ALLOW_SIMULATED_ADAPTERS: z
    .union([z.boolean(), z.string()])
    .transform((val) => (typeof val === 'boolean' ? val : val.toLowerCase() === 'true'))
    .default(true),
  OBSERVE_APP_KEY: z.string().optional(),
  OBSERVE_APP_SECRET: z.string().optional(),
  SENTRY_DSN: z.string().optional(),
});

export type AppEnv = z.infer<typeof envSchema>;
