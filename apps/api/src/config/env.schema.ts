import { z } from 'zod';

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

export const envSchema = z.object({
  NODE_ENV: z.preprocess(emptyToUndefined, z.enum(['development', 'test', 'production']).default('development')),
  PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(3000)),
  DATABASE_URL: z.preprocess(emptyToUndefined, z.string().min(1).default('pglite://memory')),
  REDIS_URL: z.preprocess(emptyToUndefined, z.string().optional()),
  ADMIN_API_KEY: z.preprocess(
    emptyToUndefined,
    z.string().min(16).default('dev-admin-api-key-change-me-32-bytes-minimum'),
  ),
  SERVICE_JWT_SECRET: z.preprocess(
    emptyToUndefined,
    z.string().min(32).default('dev-service-jwt-secret-must-be-at-least-32-bytes-long'),
  ),
  KMS_PROVIDER: z.preprocess(emptyToUndefined, z.enum(['local', 'aws']).default('local')),
  LOCAL_KMS_MASTER_KEY_BASE64: z.preprocess(
    emptyToUndefined,
    z.string().min(32).default('MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY='),
  ),
  ALLOW_SIMULATED_ADAPTERS: z
    .union([z.boolean(), z.string()])
    .transform((val) => (typeof val === 'boolean' ? val : val.toLowerCase() === 'true'))
    .default(true),
  GEMINI_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  GEMINI_MODEL: z.preprocess(emptyToUndefined, z.string().default('gemini-3.1-flash-lite')),
  GEMINI_API_BASE_URL: z.preprocess(
    emptyToUndefined,
    z.string().url().default('https://generativelanguage.googleapis.com'),
  ),
  OPENAI_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  OPENAI_API_BASE_URL: z.preprocess(
    emptyToUndefined,
    z.string().url().default('https://api.openai.com/v1'),
  ),
  OBSERVE_APP_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  OBSERVE_APP_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  SENTRY_DSN: z.preprocess(emptyToUndefined, z.string().optional()),
  LIVEKIT_URL: z.preprocess(emptyToUndefined, z.string().optional()),
  LIVEKIT_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  LIVEKIT_API_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  SIP_OUTBOUND_TRUNK_ID: z.preprocess(emptyToUndefined, z.string().optional()),
});

export type AppEnv = z.infer<typeof envSchema>;
