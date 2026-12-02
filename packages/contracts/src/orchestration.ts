import { z } from 'zod';

export const LLM_PROVIDERS = ['gemini', 'openai', 'mock'] as const;
export type LlmProviderKey = (typeof LLM_PROVIDERS)[number];

export const ESCALATION_REASONS = [
  'USER_REQUESTED_HUMAN',
  'UPSTREAM_UNAVAILABLE',
  'REPEATED_TOOL_FAILURE',
  'UNSUPPORTED_CAPABILITY',
  'SENSITIVE_OR_PAYMENT_REQUEST',
  'POLICY_BLOCKED',
] as const;
export type EscalationReason = (typeof ESCALATION_REASONS)[number];

export const createAgentConfigSchema = z.object({
  name: z.string().trim().min(2).max(120),
  llmProvider: z.enum(LLM_PROVIDERS).default('gemini'),
  llmModel: z.string().trim().min(2).max(120).default('gemini-3.1-flash-lite'),
  temperature: z.number().min(0).max(0.5).default(0.1),
  murfVoiceId: z.string().trim().min(2).max(80).default('en-GB-ruby'),
  murfSttModel: z.string().trim().min(2).max(80).default('finch_global_1.0'),
  systemPrompt: z
    .string()
    .trim()
    .min(10)
    .max(8000)
    .default(
      'You are a polite, concise hotel reception assistant. Answer strictly using verified data returned by business tools. Never invent room availability, prices, or booking confirmations.',
    ),
  greetingText: z
    .string()
    .trim()
    .min(2)
    .max(500)
    .default('Hello! Thank you for calling. How may I assist you with your stay today?'),
  consentDisclosure: z
    .string()
    .trim()
    .min(2)
    .max(500)
    .default(
      'You are speaking with an AI assistant. This conversation may be transcribed for booking accuracy and quality.',
    ),
  escalationPhone: z.string().trim().min(6).max(32).optional(),
  allowedTools: z.array(z.string().trim().min(1)).default([
    'hotel_check_availability',
    'hotel_get_room_rates',
    'hotel_get_reservation',
    'request_human_handoff',
  ]),
  maxToolCallsPerTurn: z.number().int().min(1).max(6).default(3),
  maxToolCallsPerSession: z.number().int().min(1).max(30).default(10),
  isActive: z.boolean().default(true),
});
export type CreateAgentConfigInput = z.infer<typeof createAgentConfigSchema>;

export const updateAgentConfigSchema = createAgentConfigSchema.partial();
export type UpdateAgentConfigInput = z.infer<typeof updateAgentConfigSchema>;

export const startSessionSchema = z.object({
  agentConfigId: z.string().uuid().optional(),
  integrationId: z.string().uuid().optional(),
  channel: z.enum(['TEXT_SIM', 'WEBRTC', 'SIP_PHONE']).default('TEXT_SIM'),
});
export type StartSessionInput = z.infer<typeof startSessionSchema>;

export const sessionTurnInputSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  /** Explicit confirmation signal for a pending sensitive write operation */
  confirmAction: z.boolean().optional(),
  confirmationToken: z.string().trim().min(8).max(256).optional(),
});
export type SessionTurnInput = z.infer<typeof sessionTurnInputSchema>;

export const requestHumanHandoffInputSchema = z.object({
  reason: z.enum(ESCALATION_REASONS),
  summary: z.string().trim().min(3).max(500),
});
export type RequestHumanHandoffInput = z.infer<typeof requestHumanHandoffInputSchema>;

export interface JsonSchemaProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';
  description?: string;
  enum?: readonly string[];
  properties?: Record<string, JsonSchemaProperty>;
  required?: readonly string[];
  items?: JsonSchemaProperty;
}

export interface BusinessToolDefinition {
  name: string;
  operation: string;
  mode: 'read' | 'write' | 'escalation';
  requiresConfirmation: boolean;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, JsonSchemaProperty>;
    required: readonly string[];
  };
}

export interface PendingConfirmationIntent {
  token: string;
  toolName: string;
  operation: string;
  args: Record<string, unknown>;
  argsHash: string;
  idempotencyKey: string;
  summary: string;
  createdAt: string;
  expiresAt: string;
}

export interface StoredConversationMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: Array<{
    id: string;
    name: string;
    args: Record<string, unknown>;
    thoughtSignature?: string;
  }>;
  timestamp: string;
}
