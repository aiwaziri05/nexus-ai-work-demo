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

class NexusApiLlmStream extends llm.LLMStream {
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

    if (!latestUserText) {
      this.queue.put({
        id: requestId,
        delta: { role: 'assistant', content: 'I did not catch that—could you please repeat?' },
      });
      return;
    }

    const startedAt = Date.now();
    this.opts.tracker?.recordTranscript('user', latestUserText);
    const fillerDelayMs = this.opts.fillerDelayMs ?? 450;
    const fillerPhrase =
      this.opts.fillerPhrase ?? 'One moment while I check our reservation system for you. ';

    let fillerEmitted = false;
    const fillerTimer = setTimeout(() => {
      if (!this.abortController.signal.aborted && !fillerEmitted) {
        fillerEmitted = true;
        this.opts.tracker?.recordTtsChars(fillerPhrase);
        this.queue.put({
          id: `${requestId}-filler`,
          delta: { role: 'assistant', content: fillerPhrase },
        });
      }
    }, fillerDelayMs);

    try {
      const turn: VoiceTurnResponse = await this.opts.coreApi.executeTurn({
        tenantId: this.opts.tenantId,
        sessionId: this.opts.sessionId,
        message: latestUserText,
        correlationId: requestId,
      });

      clearTimeout(fillerTimer);
      this.opts.tracker?.recordOrchestratorTurn(Date.now() - startedAt);
      this.opts.tracker?.recordTtsChars(turn.reply);
      this.opts.tracker?.recordTranscript('assistant', turn.reply);

      if (this.abortController.signal.aborted) {
        return;
      }

      this.queue.put({
        id: requestId,
        delta: { role: 'assistant', content: turn.reply },
        ...(turn.usage
          ? {
              usage: {
                promptTokens: turn.usage.inputTokens,
                completionTokens: turn.usage.outputTokens,
                promptCachedTokens: 0,
                totalTokens: turn.usage.inputTokens + turn.usage.outputTokens,
              },
            }
          : {}),
      });

      if (turn.status === 'ESCALATED' && turn.escalation) {
        this.opts.onEscalation?.(turn.escalation);
      }
    } catch (err) {
      clearTimeout(fillerTimer);
      console.error(
        `[VOICE-WORKER] Core API turn failed for session ${this.opts.sessionId}:`,
        err instanceof Error ? err.message : String(err),
      );
      if (!this.abortController.signal.aborted) {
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
 * LiveKit Agents LLM adapter that delegates every conversational turn over authenticated HTTP
 * to `apps/api`'s Phase 3 Orchestration Engine (Gemini + Tool Policy + Integration Gateway).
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
