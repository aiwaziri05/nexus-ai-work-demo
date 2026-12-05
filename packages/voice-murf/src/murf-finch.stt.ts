import { stt, type APIConnectOptions, type AudioBuffer } from '@livekit/agents';
import type { AudioFrame } from '@livekit/rtc-node';
import WebSocket from 'ws';
import { z } from 'zod';
import type { VoiceTelemetrySink } from './speech-provider.interface.js';

export interface MurfFinchSttOptions {
  apiKey: string;
  wsUrl?: string;
  model?: 'finch_global_1.0' | 'finch_indic_1.0' | string;
  sampleRate?: number;
  language?: string;
  keepAliveIntervalMs?: number;
  maxReconnects?: number;
  telemetry?: VoiceTelemetrySink;
}

const finchMessageSchema = z
  .object({
    type: z.string().optional(),
    transcript: z.string().optional(),
    is_final: z.boolean().optional(),
    confidence: z.number().optional(),
    request_id: z.string().optional(),
    rawEvent: z
      .object({
        transcript: z.string().optional(),
        request_id: z.string().optional(),
        words: z
          .array(
            z
              .object({
                word: z.string().optional(),
                text: z.string().optional(),
                start: z.number().optional(),
                end: z.number().optional(),
                confidence: z.number().optional(),
                language: z.string().optional(),
              })
              .passthrough(),
          )
          .optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export function buildFinchWsUrl(baseUrl: string, model: string, sampleRate: number): string {
  const url = new URL(baseUrl);
  url.searchParams.set('model', model);
  url.searchParams.set('sample_rate', String(sampleRate));
  url.searchParams.set('encoding', 'pcm_s16le');
  return url.toString();
}

export class MurfFinchSpeechStream extends stt.SpeechStream {
  public label = 'murf.FinchSTT';
  private readonly opts: Required<
    Pick<
      MurfFinchSttOptions,
      'apiKey' | 'wsUrl' | 'model' | 'sampleRate' | 'language' | 'keepAliveIntervalMs' | 'maxReconnects'
    >
  > & { telemetry?: VoiceTelemetrySink };
  private speechStarted = false;
  private awaitingFinal = false;
  private lastAudioSentAt = 0;
  private pendingFinalResolver: (() => void) | null = null;

  constructor(
    parentStt: stt.STT,
    options: MurfFinchSttOptions,
    connOptions?: APIConnectOptions,
  ) {
    const sampleRate = options.sampleRate ?? 16_000;
    super(parentStt, sampleRate, connOptions);
    this.opts = {
      apiKey: options.apiKey,
      wsUrl: options.wsUrl ?? 'wss://us-east.api.murf.ai/v1/transcription/stream-input',
      model: options.model ?? 'finch_global_1.0',
      sampleRate,
      language: options.language ?? 'en',
      keepAliveIntervalMs: options.keepAliveIntervalMs ?? 10_000,
      maxReconnects: options.maxReconnects ?? 2,
      telemetry: options.telemetry,
    };
  }

  protected async run(): Promise<void> {
    if (!this.opts.apiKey) {
      throw new Error('MURF_API_KEY is required for MurfFinchSTT');
    }

    const wsUrl = buildFinchWsUrl(this.opts.wsUrl, this.opts.model, this.opts.sampleRate);
    let ws = await this.openSocket(wsUrl);
    let reconnects = 0;

    const keepAliveTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }, this.opts.keepAliveIntervalMs);

    const onAbort = () => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, 'stream aborted');
      }
    };
    this.abortSignal.addEventListener('abort', onAbort, { once: true });

    const attachListeners = (socket: WebSocket, onClosed: () => void) => {
      socket.on('message', (data: WebSocket.RawData) => {
        const rawStr = typeof data === 'string' ? data : Buffer.from(data as Buffer).toString('utf8');
        this.handleServerMessage(rawStr);
      });
      socket.on('close', onClosed);
    };

    let closeResolver: (() => void) | null = null;
    let closedPromise = new Promise<void>((resolve) => {
      closeResolver = resolve;
    });

    attachListeners(ws, () => closeResolver?.());

    try {
      let hasUnfinalizedAudio = false;
      this.awaitingFinal = false;

      for await (const item of this.input) {
        if (this.abortSignal.aborted) {
          break;
        }

        if (ws.readyState !== WebSocket.OPEN) {
          if (reconnects < this.opts.maxReconnects) {
            reconnects += 1;
            this.opts.telemetry?.onSocketReconnect?.({ component: 'stt', attempt: reconnects });
            ws = await this.openSocket(wsUrl);
            closedPromise = new Promise<void>((resolve) => {
              closeResolver = resolve;
            });
            attachListeners(ws, () => closeResolver?.());
          } else {
            throw new Error('Murf Finch WebSocket disconnected and max reconnect attempts exceeded');
          }
        }

        if (item === stt.SpeechStream.FLUSH_SENTINEL) {
          if (hasUnfinalizedAudio) {
            hasUnfinalizedAudio = false;
            this.awaitingFinal = true;
            ws.send(JSON.stringify({ type: 'Finalize' }));
          }
          continue;
        }

        const pcmBuffer = this.frameToPcmBuffer(item);
        this.lastAudioSentAt = Date.now();
        hasUnfinalizedAudio = true;
        this.awaitingFinal = false;
        ws.send(pcmBuffer, { binary: true });
      }

      if (ws.readyState === WebSocket.OPEN) {
        const finalReceivedPromise = new Promise<void>((resolve) => {
          this.pendingFinalResolver = resolve;
        });

        if (hasUnfinalizedAudio) {
          hasUnfinalizedAudio = false;
          this.awaitingFinal = true;
          ws.send(JSON.stringify({ type: 'Finalize' }));
        }

        if (this.awaitingFinal || this.speechStarted) {
          // Wait briefly for trailing final transcript before graceful close
          await Promise.race([
            finalReceivedPromise,
            closedPromise,
            new Promise<void>((resolve) => setTimeout(resolve, 600)),
          ]);
        }
        this.pendingFinalResolver = null;
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(1000, 'input ended');
        }
      }
    } finally {
      clearInterval(keepAliveTimer);
      this.abortSignal.removeEventListener('abort', onAbort);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, 'cleanup');
      }
    }
  }

  private handleServerMessage(rawJson: string): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawJson);
    } catch {
      return;
    }

    const parsed = finchMessageSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return;
    }

    const msg = parsed.data;
    const text = (msg.transcript ?? msg.rawEvent?.transcript ?? '').trim();
    if (!text) {
      return;
    }

    // Drop pure punctuation or very low-confidence background noise hallucinations
    const hasAlnum = /[a-z0-9]/i.test(text);
    const confidence = typeof msg.confidence === 'number' ? msg.confidence : 0.9;
    if (!hasAlnum || (confidence < 0.5 && text.length < 12)) {
      return;
    }

    this.markProviderProgress();

    const kind = (msg.type ?? '').toLowerCase();
    const isFinal =
      msg.is_final === true ||
      kind === 'final' ||
      kind === 'endofturn' ||
      kind === 'endofthread';

    if (!this.speechStarted) {
      this.speechStarted = true;
      this.queue.put({
        type: stt.SpeechEventType.START_OF_SPEECH,
        requestId: msg.request_id ?? msg.rawEvent?.request_id,
      });
    }

    const speechData: stt.SpeechData = {
      language: this.opts.language as stt.SpeechData['language'],
      text,
      startTime: 0,
      endTime: 0,
      confidence: msg.confidence ?? 0.9,
    };

    if (isFinal) {
      const latencyMs = this.lastAudioSentAt > 0 ? Date.now() - this.lastAudioSentAt : 0;
      this.opts.telemetry?.onSttFinal?.({
        latencyMs,
        transcriptLength: text.length,
        provider: 'murf-finch',
      });
      this.queue.put({
        type: stt.SpeechEventType.FINAL_TRANSCRIPT,
        alternatives: [speechData],
        requestId: msg.request_id ?? msg.rawEvent?.request_id,
        speechEndTime: Date.now(),
      });
      this.queue.put({
        type: stt.SpeechEventType.END_OF_SPEECH,
        alternatives: [speechData],
        requestId: msg.request_id ?? msg.rawEvent?.request_id,
      });
      this.speechStarted = false;
      this.awaitingFinal = false;
      this.pendingFinalResolver?.();
      this.pendingFinalResolver = null;
    } else {
      this.queue.put({
        type: stt.SpeechEventType.INTERIM_TRANSCRIPT,
        alternatives: [speechData],
        requestId: msg.request_id ?? msg.rawEvent?.request_id,
      });
    }
  }

  private openSocket(url: string): Promise<WebSocket> {
    return new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(url, {
        headers: { 'api-key': this.opts.apiKey },
        handshakeTimeout: 8_000,
      });
      const onOpen = () => {
        ws.off('error', onError);
        resolve(ws);
      };
      const onError = (err: Error) => {
        ws.off('open', onOpen);
        reject(err);
      };
      ws.once('open', onOpen);
      ws.once('error', onError);
    });
  }

  private frameToPcmBuffer(frame: AudioFrame): Buffer {
    return Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
  }
}

/**
 * Custom TypeScript LiveKit Agents STT plugin for Murf Finch 1.0 streaming WebSocket API.
 */
export class MurfFinchSTT extends stt.STT {
  public label = 'murf.FinchSTT';
  private readonly options: MurfFinchSttOptions;

  constructor(options: MurfFinchSttOptions) {
    super({
      streaming: true,
      interimResults: true,
      alignedTranscript: 'word',
    });
    this.options = options;
  }

  public override get model(): string {
    return this.options.model ?? 'finch_global_1.0';
  }

  public override get provider(): string {
    return 'murf-finch';
  }

  public stream(options?: { connOptions?: APIConnectOptions }): MurfFinchSpeechStream {
    return new MurfFinchSpeechStream(this, this.options, options?.connOptions);
  }

  protected async _recognize(
    frame: AudioBuffer,
    abortSignal?: AbortSignal,
  ): Promise<stt.SpeechEvent> {
    const stream = this.stream();
    const frames = Array.isArray(frame) ? frame : [frame];
    for (const f of frames) {
      stream.pushFrame(f);
    }
    stream.flush();
    stream.endInput();

    let finalEvent: stt.SpeechEvent | null = null;
    for await (const ev of stream) {
      if (abortSignal?.aborted) {
        stream.close();
        break;
      }
      if (ev.type === stt.SpeechEventType.FINAL_TRANSCRIPT) {
        finalEvent = ev;
      }
    }

    return (
      finalEvent ?? {
        type: stt.SpeechEventType.FINAL_TRANSCRIPT,
        alternatives: [
          {
            language: (this.options.language ?? 'en') as stt.SpeechData['language'],
            text: '',
            startTime: 0,
            endTime: 0,
            confidence: 0,
          },
        ],
      }
    );
  }
}
