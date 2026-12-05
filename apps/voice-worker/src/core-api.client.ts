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

const resolvedDidSchema = z.object({
  routeId: z.string().uuid(),
  tenantId: z.string().uuid(),
  tenantName: z.string(),
  timezone: z.string(),
  didNumber: z.string(),
  callerMasked: z.string(),
  agentConfigId: z.string().uuid(),
  integrationId: z.string().uuid().nullable().optional(),
  sipTrunkId: z.string().nullable().optional(),
  transferMode: z.enum(['SIP_REFER', 'WARM_BRIDGE']).default('SIP_REFER'),
  escalationPhone: z.string().nullable().optional(),
  recordingConsentRequired: z.boolean().default(true),
  consentDisclosure: z.string(),
  greetingText: z.string(),
  murfVoiceId: z.string(),
  murfSttModel: z.string(),
});

export type ResolvedSipDid = z.infer<typeof resolvedDidSchema>;

const callSessionResponseSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  status: z.string(),
  livekitRoomName: z.string(),
  callerMasked: z.string(),
  consentAnnounced: z.boolean(),
  transferStatus: z.string().optional(),
  durationSeconds: z.number().int().optional(),
});

export type CallSessionRecord = z.infer<typeof callSessionResponseSchema>;

const transferResponseSchema = z.object({
  transferred: z.boolean(),
  transferMode: z.string(),
  transferId: z.string().nullable().optional(),
  provider: z.string(),
  errorMessage: z.string().optional(),
  callbackTicket: z
    .object({
      id: z.string().uuid(),
      status: z.string(),
    })
    .nullable()
    .optional(),
});

export type TransferCallResponse = z.infer<typeof transferResponseSchema>;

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
    this.authHeaders = options.adminApiKey
      ? { 'x-api-key': options.adminApiKey }
      : options.bearerToken
        ? { Authorization: `Bearer ${options.bearerToken}` }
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
    signal?: AbortSignal;
  }): Promise<VoiceTurnResponse> {
    const signal = params.signal
      ? AbortSignal.any([params.signal, AbortSignal.timeout(35_000)])
      : AbortSignal.timeout(35_000);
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
        signal,
      },
    );

    if (!res.ok) {
      throw new Error(`Core API turn execution failed with HTTP ${res.status}`);
    }
    return turnResponseSchema.parse(await res.json());
  }

  /**
   * Streaming turn execution via Core API SSE (`/turns/stream`).
   * Delivers Gemini text deltas and real `tool_start` signals incrementally so Murf TTS
   * begins speaking on the very first clause. Transparently falls back to `executeTurn`
   * if the server does not expose `/turns/stream` (HTTP 404).
   */
  public async executeTurnStream(
    params: {
      tenantId: string;
      sessionId: string;
      message: string;
      correlationId?: string;
      signal?: AbortSignal;
    },
    handlers: {
      onDelta?: (text: string) => void;
      onToolStart?: (ev: { toolName: string; operation: string }) => void;
      onFallbackNonStreaming?: () => void;
    },
  ): Promise<VoiceTurnResponse> {
    const signal = params.signal
      ? AbortSignal.any([params.signal, AbortSignal.timeout(35_000)])
      : AbortSignal.timeout(35_000);

    const res = await this.fetchImpl(
      `${this.baseUrl}/v1/tenants/${params.tenantId}/sessions/${params.sessionId}/turns/stream`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...this.authHeaders,
          ...(params.correlationId ? { 'X-Correlation-Id': params.correlationId } : {}),
        },
        body: JSON.stringify({ message: params.message }),
        signal,
      },
    );

    if (res.status === 404) {
      handlers.onFallbackNonStreaming?.();
      const turn = await this.executeTurn(params);
      handlers.onDelta?.(turn.reply);
      return turn;
    }

    if (!res.ok || !res.body) {
      throw new Error(`Core API streaming turn failed with HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let currentEvent = 'message';
    let finalTurn: VoiceTurnResponse | null = null;
    let streamError: string | null = null;

    const processLine = (rawLine: string) => {
      const line = rawLine.replace(/\r$/, '');
      if (line === '') {
        currentEvent = 'message';
        return;
      }
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
        return;
      }
      if (!line.startsWith('data:')) {
        return;
      }
      const dataStr = line.slice(5).trim();
      if (!dataStr) {
        return;
      }
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(dataStr) as Record<string, unknown>;
      } catch {
        return;
      }

      if (currentEvent === 'delta' && typeof payload.text === 'string' && payload.text.length > 0) {
        handlers.onDelta?.(payload.text);
      } else if (currentEvent === 'tool_start') {
        handlers.onToolStart?.({
          toolName: String(payload.toolName ?? ''),
          operation: String(payload.operation ?? ''),
        });
      } else if (currentEvent === 'done') {
        finalTurn = turnResponseSchema.parse(payload);
      } else if (currentEvent === 'error') {
        streamError = String(payload.message ?? 'Streaming turn error');
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let nl = buffer.indexOf('\n');
        while (nl !== -1) {
          processLine(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
          nl = buffer.indexOf('\n');
        }
      }
      if (buffer.trim().length > 0) {
        processLine(buffer);
      }
    } finally {
      reader.releaseLock();
    }

    if (streamError) {
      throw new Error(streamError);
    }
    if (!finalTurn) {
      throw new Error('Core API turn stream closed before final result');
    }
    return finalTurn;
  }

  public async resolveSipDid(params: {
    toNumber: string;
    fromNumber?: string;
    sipTrunkId?: string;
  }): Promise<ResolvedSipDid> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/telephony/dispatch/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.authHeaders,
      },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(5_000),
    });

    if (!res.ok) {
      throw new Error(`Core API SIP DID resolution failed with HTTP ${res.status}`);
    }
    return resolvedDidSchema.parse(await res.json());
  }

  public async startCall(params: {
    tenantId: string;
    sessionId?: string;
    agentConfigId?: string;
    integrationId?: string;
    channel: 'WEBRTC' | 'SIP_PHONE';
    livekitRoomName: string;
    sipCallId?: string;
    sipParticipantIdentity?: string;
    didNumber?: string;
    callerNumber?: string;
  }): Promise<CallSessionRecord> {
    const { tenantId, ...body } = params;
    const res = await this.fetchImpl(`${this.baseUrl}/v1/tenants/${tenantId}/calls`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.authHeaders,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) {
      throw new Error(`Core API startCall failed with HTTP ${res.status}`);
    }
    return callSessionResponseSchema.parse(await res.json());
  }

  public async answerCall(params: {
    tenantId: string;
    callId: string;
    consentAnnounced: boolean;
    consentAcknowledged: boolean;
  }): Promise<CallSessionRecord> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/v1/tenants/${params.tenantId}/calls/${params.callId}/answer`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.authHeaders,
        },
        body: JSON.stringify({
          consentAnnounced: params.consentAnnounced,
          consentAcknowledged: params.consentAcknowledged,
        }),
        signal: AbortSignal.timeout(8_000),
      },
    );

    if (!res.ok) {
      throw new Error(`Core API answerCall failed with HTTP ${res.status}`);
    }
    return callSessionResponseSchema.parse(await res.json());
  }

  public async initiateTransfer(params: {
    tenantId: string;
    callId: string;
    reason: string;
    targetPhone?: string;
    transferMode?: 'SIP_REFER' | 'WARM_BRIDGE';
    notes?: string;
  }): Promise<TransferCallResponse> {
    const { tenantId, callId, ...body } = params;
    const res = await this.fetchImpl(
      `${this.baseUrl}/v1/tenants/${tenantId}/calls/${callId}/transfer`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.authHeaders,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12_000),
      },
    );

    if (!res.ok) {
      throw new Error(`Core API initiateTransfer failed with HTTP ${res.status}`);
    }
    return transferResponseSchema.parse(await res.json());
  }

  public async completeCall(params: {
    tenantId: string;
    callId: string;
    finalStatus: 'COMPLETED' | 'FAILED' | 'ABANDONED';
    outcomeTag?: 'RESOLVED' | 'TRANSFERRED' | 'CALLBACK_SCHEDULED' | 'ABANDONED' | 'FAILED_UPSTREAM';
    summary?: string;
    failureReason?: string;
    durationSeconds?: number;
    transcript?: Array<{ role: 'user' | 'assistant' | 'system'; text: string; timestamp?: string }>;
    latencySummary?: Record<string, unknown>;
    usage?: {
      telephonySeconds?: number;
      murfSttSeconds: number;
      murfTtsChars: number;
    };
  }): Promise<void> {
    const { tenantId, callId, ...body } = params;
    const res = await this.fetchImpl(
      `${this.baseUrl}/v1/tenants/${tenantId}/calls/${callId}/complete`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.authHeaders,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      },
    );

    if (!res.ok) {
      throw new Error(`Core API completeCall failed with HTTP ${res.status}`);
    }
  }
}
