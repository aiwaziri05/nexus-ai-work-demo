import { z } from 'zod';

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

/**
 * Security Boundary (ADR-001): `apps/voice-worker` holds ONLY media/speech/API-bridge config.
 * It MUST NEVER hold DATABASE_URL, KMS keys, GEMINI_API_KEY, or external customer PMS credentials.
 */
export const voiceWorkerEnvSchema = z.object({
  NODE_ENV: z.preprocess(emptyToUndefined, z.enum(['development', 'test', 'production']).default('development')),
  CORE_API_URL: z.preprocess(emptyToUndefined, z.string().url().default('http://127.0.0.1:3000')),
  CORE_API_TOKEN: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
  CORE_API_KEY: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
  DEFAULT_TENANT_ID: z.preprocess(emptyToUndefined, z.string().uuid().optional()),
  MURF_API_KEY: z.preprocess(emptyToUndefined, z.string().min(8).default('dev-murf-key-placeholder')),
  MURF_FINCH_WS_URL: z.preprocess(
    emptyToUndefined,
    z.string().url().default('wss://us-east.api.murf.ai/v1/transcription/stream-input'),
  ),
  MURF_FALCON_WS_URL: z.preprocess(
    emptyToUndefined,
    z.string().url().default('wss://us-east.api.murf.ai/v1/speech/stream-input'),
  ),
  LIVEKIT_URL: z.preprocess(emptyToUndefined, z.string().optional()),
  LIVEKIT_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  LIVEKIT_API_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  FILLER_DELAY_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(100).max(5000).default(1800)),
});

export type VoiceWorkerEnv = z.infer<typeof voiceWorkerEnvSchema>;

export const FORBIDDEN_VOICE_WORKER_ENV_KEYS = [
  'DATABASE_URL',
  'DATABASE_MIGRATION_URL',
  'LOCAL_KMS_MASTER_KEY_BASE64',
  'GEMINI_API_KEY',
  'OPENAI_API_KEY',
  'MEWS_DEMO_ACCESS_TOKEN',
] as const;

export function assertNoForbiddenSecretsInConfig(env: Record<string, unknown>): void {
  const parsed = voiceWorkerEnvSchema.parse(env);
  for (const key of FORBIDDEN_VOICE_WORKER_ENV_KEYS) {
    if (key in parsed) {
      throw new Error(`Security violation: ${key} must never exist on VoiceWorkerEnv`);
    }
  }
}
