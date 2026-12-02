import { z } from 'zod';

const bootstrapResponseSchema = z.object({
  sessionId: z.string().uuid(),
  status: z.string(),
  channel: z.string(),
  agentConfigId: z.string().uuid(),
  greetingText: z.string(),
  consentDisclosure: z.string(),
  murfVoiceId: z.string().default('en-GB-ruby'),
  murfSttModel: z.string().default('finch_global_1.0'),
  escalationPhone: z.string().nullable().optional(),
});

export type BootstrappedVoiceSession = z.infer<typeof bootstrapResponseSchema>;

const turnResponseSchema = z.object({
  sessionId: z.string(),
  status: z.string(),
  reply: z.string(),
  escalation: z
    .object({
      reason: z.string(),
      escalationPhone: z.string().nullable(),
    })
    .optional(),
  pendingConfirmation: z
    .object({
      token: z.string(),
      toolName: z.string(),
      summary: z.string(),
      expiresAt: z.string(),
    })
    .nullable()
    .optional(),
  usage: z
    .object({
      inputTokens: z.number().int(),
      outputTokens: z.number().int(),
    })
    .optional(),
});

export type VoiceTurnResponse = z.infer<typeof turnResponseSchema>;

export interface CoreApiClientOptions {
  baseUrl: string;
  bearerToken?: string;
  adminApiKey?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Isolated HTTP bridge from `apps/voice-worker` to `apps/api`.
 * Never accesses PostgreSQL, KMS, or external vendor APIs directly.
 */
export class CoreApiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly authHeaders: Record<string, string>;

  constructor(options: CoreApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.authHeaders = options.bearerToken
      ? { Authorization: `Bearer ${options.bearerToken}` }
      : options.adminApiKey
        ? { 'x-api-key': options.adminApiKey }
        : {};
  }

  public async bootstrapSession(params: {
    tenantId: string;
    channel?: 'WEBRTC' | 'SIP_PHONE';
    agentConfigId?: string;
    integrationId?: string;
    correlationId?: string;
  }): Promise<BootstrappedVoiceSession> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/tenants/${params.tenantId}/sessions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.authHeaders,
        ...(params.correlationId ? { 'X-Correlation-Id': params.correlationId } : {}),
      },
      body: JSON.stringify({
        channel: params.channel ?? 'WEBRTC',
        ...(params.agentConfigId ? { agentConfigId: params.agentConfigId } : {}),
        ...(params.integrationId ? { integrationId: params.integrationId } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`Core API session bootstrap failed with HTTP ${res.status}`);
    }
    return bootstrapResponseSchema.parse(await res.json());
  }

  public async executeTurn(params: {
    tenantId: string;
    sessionId: string;
    message: string;
    correlationId?: string;
  }): Promise<VoiceTurnResponse> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/v1/tenants/${params.tenantId}/sessions/${params.sessionId}/turns`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.authHeaders,
          ...(params.correlationId ? { 'X-Correlation-Id': params.correlationId } : {}),
        },
        body: JSON.stringify({ message: params.message }),
        signal: AbortSignal.timeout(25_000),
      },
    );

    if (!res.ok) {
      throw new Error(`Core API turn execution failed with HTTP ${res.status}`);
    }
    return turnResponseSchema.parse(await res.json());
  }
}
