import { randomUUID } from 'node:crypto';
import { llm, type APIConnectOptions } from '@livekit/agents';
import type { CoreApiClient, VoiceTurnResponse } from './core-api.client.js';
import type { VoiceLatencyTracker } from './telemetry.js';

export interface NexusApiLlmOptions {
  coreApi: CoreApiClient;
  tenantId: string;
  sessionId: string;
  fillerDelayMs?: number;
  fillerPhrase?: string;
  tracker?: VoiceLatencyTracker;
  onEscalation?: (escalation: { reason: string; escalationPhone: string | null }) => void;
}

const TOOL_ACKNOWLEDGEMENTS = [
  'One moment while I check that for you. ',
  'Let me look that up right now. ',
  'Just a second while I check availability. ',
] as const;

const NOISE_ONLY_UTTERANCES = new Set([
  'um',
  'uh',
  'uhh',
  'umm',
  'hmm',
  'hm',
  'mm',
  'mhm',
  'ah',
  'oh',
  'eh',
  'shh',
  'huh',
]);

/**
 * Filters out background-noise STT hallucinations (punctuation-only, single-letter glitches,
 * or solitary vocalized fillers like "um"/"hmm") so background noise never triggers a bogus turn.
 * Deliberate short answers like "yes", "no", "ok", "hi", "bye" always pass through.
 */
export function isLikelyBackgroundNoise(rawText: string): boolean {
  const cleaned = rawText.trim().toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
  if (cleaned.length <= 1) {
    return true;
  }
  if (NOISE_ONLY_UTTERANCES.has(cleaned)) {
    return true;
  }
  return false;
}

class NexusApiLlmStream extends llm.LLMStream {
  private static ackCounter = 0;

  constructor(
    parent: llm.LLM,
    private readonly opts: NexusApiLlmOptions,
    params: {
      chatCtx: llm.ChatContext;
      toolCtx?: llm.ToolContextLike;
      connOptions: APIConnectOptions;
    },
  ) {
    super(parent, params);
  }

  protected async run(): Promise<void> {
    const latestUserText = this.extractLatestUserUtterance();
    const requestId = `turn-${randomUUID().slice(0, 10)}`;

    // Silently ignore empty or background-noise-only STT artifacts instead of speaking back to noise
    if (!latestUserText || isLikelyBackgroundNoise(latestUserText)) {
      return;
    }

    const startedAt = Date.now();
    this.opts.tracker?.recordTranscript('user', latestUserText);
    const fillerDelayMs = this.opts.fillerDelayMs ?? 1_800;

    let fillerTimer: ReturnType<typeof setTimeout> | null = null;
    let fillerEmitted = false;
    let streamedAnyDelta = false;
    let chunkSeq = 0;

    const clearFillerTimer = () => {
      if (fillerTimer) {
        clearTimeout(fillerTimer);
        fillerTimer = null;
      }
    };

    const scheduleToolAcknowledgement = () => {
      if (fillerTimer || fillerEmitted || streamedAnyDelta) {
        return;
      }
      const phrase =
        this.opts.fillerPhrase ??
        TOOL_ACKNOWLEDGEMENTS[NexusApiLlmStream.ackCounter++ % TOOL_ACKNOWLEDGEMENTS.length]!;
      fillerTimer = setTimeout(() => {
        fillerTimer = null;
        if (!this.abortController.signal.aborted && !fillerEmitted && !streamedAnyDelta) {
          fillerEmitted = true;
          this.opts.tracker?.recordTtsChars(phrase);
          this.queue.put({
            id: `${requestId}-ack`,
            delta: { role: 'assistant', content: phrase },
          });
        }
      }, fillerDelayMs);
    };

    try {
      const turn: VoiceTurnResponse = await this.opts.coreApi.executeTurnStream(
        {
          tenantId: this.opts.tenantId,
          sessionId: this.opts.sessionId,
          message: latestUserText,
          correlationId: requestId,
          signal: this.abortController.signal,
        },
        {
          onToolStart: () => {
            // ONLY schedule a brief spoken acknowledgement when a REAL live PMS/Clinic lookup runs!
            scheduleToolAcknowledgement();
          },
          onFallbackNonStreaming: () => {
            // Legacy non-streaming server fallback
            scheduleToolAcknowledgement();
          },
          onDelta: (text) => {
            clearFillerTimer();
            if (this.abortController.signal.aborted || !text) {
              return;
            }
            streamedAnyDelta = true;
            chunkSeq += 1;
            this.queue.put({
              id: `${requestId}-c${chunkSeq}`,
              delta: { role: 'assistant', content: text },
            });
          },
        },
      );

      clearFillerTimer();
      this.opts.tracker?.recordOrchestratorTurn(Date.now() - startedAt);
      this.opts.tracker?.recordTtsChars(turn.reply);
      this.opts.tracker?.recordTranscript('assistant', turn.reply);

      if (this.abortController.signal.aborted) {
        return;
      }

      if (!streamedAnyDelta && turn.reply) {
        this.queue.put({
          id: requestId,
          delta: { role: 'assistant', content: turn.reply },
        });
      }

      if (turn.usage) {
        this.queue.put({
          id: `${requestId}-usage`,
          usage: {
            promptTokens: turn.usage.inputTokens,
            completionTokens: turn.usage.outputTokens,
            promptCachedTokens: 0,
            totalTokens: turn.usage.inputTokens + turn.usage.outputTokens,
          },
        });
      }

      if (turn.status === 'ESCALATED' && turn.escalation) {
        this.opts.onEscalation?.(turn.escalation);
      }
    } catch (err) {
      clearFillerTimer();
      if (this.abortController.signal.aborted) {
        return;
      }
      console.error(
        `[VOICE-WORKER] Core API turn failed for session ${this.opts.sessionId}:`,
        err instanceof Error ? err.message : String(err),
      );
      this.queue.put({
        id: `${requestId}-err`,
        delta: {
          role: 'assistant',
          content:
            'I am experiencing a brief connection issue with our booking system. Let me connect you with our front desk.',
        },
      });
    }
  }

  private extractLatestUserUtterance(): string {
    const items = [...this.chatCtx.items].reverse();
    for (const item of items) {
      if (item.type === 'message' && item.role === 'user') {
        const text = item.textContent?.trim();
        if (text) {
          return text;
        }
      }
    }
    return '';
  }
}

/**
 * LiveKit Agents LLM adapter that streams every conversational turn over authenticated SSE
 * from `apps/api`'s Orchestration Engine (Gemini SSE + Catalog Cache + Tool Policy + Gateway).
 */
export class NexusApiLlm extends llm.LLM {
  constructor(private readonly opts: NexusApiLlmOptions) {
    super();
  }

  public label(): string {
    return 'nexus.CoreApiOrchestratorLLM';
  }

  public override get model(): string {
    return 'nexus-core-orchestrator';
  }

  public override get provider(): string {
    return 'nexus-api';
  }

  public chat({
    chatCtx,
    toolCtx,
    connOptions,
  }: {
    chatCtx: llm.ChatContext;
    toolCtx?: llm.ToolContextLike;
    connOptions?: APIConnectOptions;
  }): llm.LLMStream {
    return new NexusApiLlmStream(this, this.opts, {
      chatCtx,
      toolCtx,
      connOptions: connOptions ?? { maxRetry: 1, retryIntervalMs: 500, timeoutMs: 25_000 },
    });
  }
}
