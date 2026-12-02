import { z } from 'zod';

/** Strict E.164 international phone number format (e.g., +2348012345678, +442071234567) */
export const e164PhoneSchema = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{6,14}$/, 'Phone number must be valid E.164 format (e.g. +2348012345678)');

export const sipTransferModeSchema = z.enum(['SIP_REFER', 'WARM_BRIDGE']);
export type SipTransferModeValue = z.infer<typeof sipTransferModeSchema>;

export const callStatusSchema = z.enum([
  'RINGING',
  'ACTIVE',
  'TRANSFERRING',
  'COMPLETED',
  'FAILED',
  'ABANDONED',
]);
export type CallStatusValue = z.infer<typeof callStatusSchema>;

export const callOutcomeTagSchema = z.enum([
  'RESOLVED',
  'TRANSFERRED',
  'CALLBACK_SCHEDULED',
  'ABANDONED',
  'FAILED_UPSTREAM',
]);
export type CallOutcomeTag = z.infer<typeof callOutcomeTagSchema>;

export const usageMetricTypeSchema = z.enum([
  'TELEPHONY_SECONDS',
  'MURF_STT_SECONDS',
  'MURF_TTS_CHARS',
  'LLM_INPUT_TOKENS',
  'LLM_OUTPUT_TOKENS',
  'PMS_API_CALLS',
]);
export type UsageMetricTypeValue = z.infer<typeof usageMetricTypeSchema>;

/**
 * Valid call lifecycle state machine transitions (Phase 5).
 * Terminal states (COMPLETED, FAILED, ABANDONED) cannot transition further.
 */
export const ALLOWED_CALL_TRANSITIONS: Record<CallStatusValue, readonly CallStatusValue[]> = {
  RINGING: ['ACTIVE', 'ABANDONED', 'FAILED'],
  ACTIVE: ['TRANSFERRING', 'COMPLETED', 'ABANDONED', 'FAILED'],
  TRANSFERRING: ['COMPLETED', 'ACTIVE', 'FAILED', 'ABANDONED'],
  COMPLETED: [],
  FAILED: [],
  ABANDONED: [],
};

export function isValidCallTransition(from: CallStatusValue, to: CallStatusValue): boolean {
  return ALLOWED_CALL_TRANSITIONS[from].includes(to);
}

/**
 * Masks an E.164 caller/target phone number so raw caller PII never leaks in logs or call listings.
 * Example: "+2348012345678" -> "+23480****5678"
 */
export function maskPhoneNumber(raw: string | null | undefined): string {
  if (!raw) return 'anonymous';
  const cleaned = raw.trim();
  if (cleaned.length <= 6) {
    return '***';
  }
  const prefix = cleaned.slice(0, Math.min(6, cleaned.length - 4));
  const suffix = cleaned.slice(-4);
  return `${prefix}****${suffix}`;
}

/**
 * Snapshot unit pricing in integer USD micros ($1.00 = 1,000,000 micros) to prevent floating-point drift.
 * Rates represent platform cost basis for gross margin & billing reconciliation:
 * - TELEPHONY_SECONDS: $0.00025/sec ($0.015/min) = 250 micros/sec
 * - MURF_STT_SECONDS:  $0.00015/sec ($0.009/min) = 150 micros/sec
 * - MURF_TTS_CHARS:    $0.00003/char ($30/1M chars) = 30 micros/char
 * - LLM_INPUT_TOKENS:  $0.0000003/token ($0.30/1M tokens) -> 300 micros per 1,000 tokens
 * - LLM_OUTPUT_TOKENS: $0.0000025/token ($2.50/1M tokens) -> 2,500 micros per 1,000 tokens
 * - PMS_API_CALLS:     $0.0001/call = 100 micros/call
 */
export const USAGE_PRICING_CONFIG: Record<
  UsageMetricTypeValue,
  { unit: string; provider: string; unitCostUsdMicros: number; scaleDivisor: number }
> = {
  TELEPHONY_SECONDS: {
    unit: 'seconds',
    provider: 'livekit-sip',
    unitCostUsdMicros: 250,
    scaleDivisor: 1,
  },
  MURF_STT_SECONDS: {
    unit: 'seconds',
    provider: 'murf-finch',
    unitCostUsdMicros: 150,
    scaleDivisor: 1,
  },
  MURF_TTS_CHARS: {
    unit: 'characters',
    provider: 'murf-falcon',
    unitCostUsdMicros: 30,
    scaleDivisor: 1,
  },
  LLM_INPUT_TOKENS: {
    unit: 'tokens',
    provider: 'google-gemini',
    unitCostUsdMicros: 300,
    scaleDivisor: 1000,
  },
  LLM_OUTPUT_TOKENS: {
    unit: 'tokens',
    provider: 'google-gemini',
    unitCostUsdMicros: 2500,
    scaleDivisor: 1000,
  },
  PMS_API_CALLS: {
    unit: 'calls',
    provider: 'integration-gateway',
    unitCostUsdMicros: 100,
    scaleDivisor: 1,
  },
};

export function computeUsageCostUsdMicros(
  metricType: UsageMetricTypeValue,
  quantity: number,
): { unit: string; provider: string; unitCostUsdMicros: number; totalCostUsdMicros: number } {
  const safeQty = Number.isFinite(quantity) && quantity > 0 ? quantity : 0;
  const pricing = USAGE_PRICING_CONFIG[metricType];
  const totalCostUsdMicros = Math.round((safeQty * pricing.unitCostUsdMicros) / pricing.scaleDivisor);
  return {
    unit: pricing.unit,
    provider: pricing.provider,
    unitCostUsdMicros: pricing.unitCostUsdMicros,
    totalCostUsdMicros,
  };
}

export const createSipRouteSchema = z.object({
  didNumber: e164PhoneSchema,
  agentConfigId: z.string().uuid().optional(),
  integrationId: z.string().uuid().optional(),
  sipTrunkId: z.string().trim().min(2).max(128).optional(),
  transferMode: sipTransferModeSchema.default('SIP_REFER'),
  escalationPhone: e164PhoneSchema.optional(),
  recordingConsentRequired: z.boolean().default(true),
});

export type CreateSipRouteInput = z.infer<typeof createSipRouteSchema>;

export const resolveSipDispatchSchema = z.object({
  toNumber: e164PhoneSchema,
  fromNumber: z.string().trim().max(64).optional(),
  sipTrunkId: z.string().trim().max(128).optional(),
});

export type ResolveSipDispatchInput = z.infer<typeof resolveSipDispatchSchema>;

export const startCallSessionSchema = z.object({
  sessionId: z.string().uuid().optional(),
  agentConfigId: z.string().uuid().optional(),
  integrationId: z.string().uuid().optional(),
  channel: z.enum(['WEBRTC', 'SIP_PHONE']).default('SIP_PHONE'),
  livekitRoomName: z.string().trim().min(2).max(160),
  sipCallId: z.string().trim().max(160).optional(),
  sipParticipantIdentity: z.string().trim().max(160).optional(),
  didNumber: e164PhoneSchema.optional(),
  callerNumber: z.string().trim().max(64).optional(),
});

export type StartCallSessionInput = z.infer<typeof startCallSessionSchema>;

export const answerCallSchema = z.object({
  consentAnnounced: z.boolean().default(true),
  consentAcknowledged: z.boolean().default(true),
});

export type AnswerCallInput = z.infer<typeof answerCallSchema>;

export const initiateTransferSchema = z.object({
  reason: z.string().trim().min(2).max(200),
  targetPhone: e164PhoneSchema.optional(),
  transferMode: sipTransferModeSchema.optional(),
  notes: z.string().trim().max(500).optional(),
  simulateTransferFailure: z.boolean().optional(),
});

export type InitiateTransferInput = z.infer<typeof initiateTransferSchema>;

export const callUsageReportSchema = z.object({
  telephonySeconds: z.number().min(0).max(86_400).optional(),
  murfSttSeconds: z.number().min(0).max(86_400).default(0),
  murfTtsChars: z.number().int().min(0).max(5_000_000).default(0),
  llmInputTokens: z.number().int().min(0).optional(),
  llmOutputTokens: z.number().int().min(0).optional(),
  pmsApiCalls: z.number().int().min(0).optional(),
});

export type CallUsageReport = z.infer<typeof callUsageReportSchema>;

export const completeCallSchema = z.object({
  finalStatus: z.enum(['COMPLETED', 'FAILED', 'ABANDONED']).default('COMPLETED'),
  outcomeTag: callOutcomeTagSchema.optional(),
  summary: z.string().trim().max(2_000).optional(),
  failureReason: z.string().trim().max(500).optional(),
  durationSeconds: z.number().int().min(0).max(86_400).optional(),
  transcript: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant', 'system']),
        text: z.string(),
        timestamp: z.string().optional(),
      }),
    )
    .optional(),
  latencySummary: z.record(z.string(), z.unknown()).optional(),
  usage: callUsageReportSchema.optional(),
});

export type CompleteCallInput = z.infer<typeof completeCallSchema>;

export const usageSummaryQuerySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

export type UsageSummaryQuery = z.infer<typeof usageSummaryQuerySchema>;
