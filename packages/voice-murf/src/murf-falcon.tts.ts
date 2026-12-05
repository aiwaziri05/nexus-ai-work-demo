import { randomUUID } from 'node:crypto';
import { tts, type APIConnectOptions } from '@livekit/agents';
import WebSocket from 'ws';
import { z } from 'zod';
import { PcmFrameBuffer } from './pcm-framer.js';
import type { VoiceTelemetrySink } from './speech-provider.interface.js';

export interface MurfFalconTtsOptions {
  apiKey: string;
  wsUrl?: string;
  model?: string;
  voiceId?: string;
  locale?: string;
  style?: string;
  rate?: number;
  pitch?: number;
  sampleRate?: number;
  telemetry?: VoiceTelemetrySink;
}

const falconAudioJsonSchema = z.object({
  audio: z.string().optional(),
  context_id: z.string().optional(),
  final: z.boolean().optional(),
  is_final: z.boolean().optional(),
  warning: z.string().optional(),
  error: z.string().optional(),
});

export function buildFalconWsUrl(baseUrl: string, model: string, sampleRate: number): string {
  const url = new URL(baseUrl);
  url.searchParams.set('model', model);
  url.searchParams.set('sample_rate', String(sampleRate));
  url.searchParams.set('channel_type', 'MONO');
  url.searchParams.set('format', 'PCM');
  return url.toString();
}

export function buildFalconVoiceConfigFrame(
  opts: Required<Pick<MurfFalconTtsOptions, 'voiceId' | 'style' | 'rate' | 'pitch'>> & {
    locale?: string;
  },
  contextId: string,
): Record<string, unknown> {
  // Murf wire rule: `context_id` MUST be a top-level sibling of `voice_config`, NEVER nested inside it.
  return {
    voice_config: {
      voice_id: opts.voiceId,
      ...(opts.locale ? { locale: opts.locale } : {}),
      style: opts.style,
      rate: opts.rate,
      pitch: opts.pitch,
    },
    context_id: contextId,
  };
}

export function buildFalconClearFrame(contextId: string): Record<string, unknown> {
  // Murf wire rule: NEVER include `text` in a `clear: true` frame.
  return {
    clear: true,
    context_id: contextId,
  };
}

export class MurfFalconSynthesizeStream extends tts.SynthesizeStream {
  public label = 'murf.FalconTTS';
  private readonly opts: Required<
    Pick<
      MurfFalconTtsOptions,
      'apiKey' | 'wsUrl' | 'model' | 'voiceId' | 'style' | 'rate' | 'pitch' | 'sampleRate'
    >
  > & { locale?: string; telemetry?: VoiceTelemetrySink };

  constructor(
    parentTts: tts.TTS,
    options: MurfFalconTtsOptions,
    connOptions?: APIConnectOptions,
  ) {
    super(parentTts, connOptions);
    this.opts = {
      apiKey: options.apiKey,
      wsUrl: options.wsUrl ?? 'wss://us-east.api.murf.ai/v1/speech/stream-input',
      model: options.model ?? 'falcon-2.1',
      voiceId: options.voiceId ?? 'Judith',
      locale: options.locale,
      style: options.style ?? 'Conversational',
      rate: options.rate ?? 0,
      pitch: options.pitch ?? 0,
      sampleRate: options.sampleRate ?? 24_000,
      telemetry: options.telemetry,
    };
  }

  protected async run(): Promise<void> {
    if (!this.opts.apiKey) {
      throw new Error('MURF_API_KEY is required for MurfFalconTTS');
    }

    const wsUrl = buildFalconWsUrl(this.opts.wsUrl, this.opts.model, this.opts.sampleRate);
    let ws = await this.openSocket(wsUrl);
    const requestId = `murf-${randomUUID().slice(0, 12)}`;
    const framer = new PcmFrameBuffer(this.opts.sampleRate, 1, 20);

    let activeContextId = `ctx-${randomUUID().slice(0, 10)}`;
    let contextConfigured = false;
    let firstTextSentAt = 0;
    let firstByteRecorded = false;
    let cleared = false;
    let droppedChunksAfterClear = 0;

    let finalResolver: (() => void) | null = null;
    let providerError: Error | null = null;
    const waitForFinal = (): Promise<void> =>
      new Promise<void>((resolve) => {
        finalResolver = resolve;
      });

    const onAbort = () => {
      if (cleared) {
        return;
      }
      const abortAt = Date.now();
      cleared = true;
      framer.clear();
      if (ws.readyState === WebSocket.OPEN) {
        // Immediately cancel active generation on Murf without dropping the WebSocket
        ws.send(JSON.stringify(buildFalconClearFrame(activeContextId)));
      }
      this.opts.telemetry?.onBargeInClear?.({
        stopLatencyMs: Date.now() - abortAt,
        clearedContextId: activeContextId,
        droppedChunks: droppedChunksAfterClear,
      });
      finalResolver?.();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, 'barge-in clear');
      }
    };

    this.abortSignal.addEventListener('abort', onAbort, { once: true });

    const attachSocketHandlers = (socket: WebSocket) => {
      socket.on('message', (raw: WebSocket.RawData, isBinary: boolean) => {
        if (cleared || this.abortSignal.aborted) {
          droppedChunksAfterClear += 1;
          return;
        }

        let pcmBytes: Buffer | null = null;
        let isFinalChunk = false;

        if (isBinary) {
          pcmBytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
        } else {
          const text = typeof raw === 'string' ? raw : Buffer.from(raw as Buffer).toString('utf8');
          let parsedJson: unknown;
          try {
            parsedJson = JSON.parse(text);
          } catch {
            return;
          }
          const parsed = falconAudioJsonSchema.safeParse(parsedJson);
          if (!parsed.success) {
            return;
          }
          if (parsed.data.error) {
            providerError = new Error(`Murf Falcon error: ${parsed.data.error}`);
            finalResolver?.();
            return;
          }
          // Strict context_id epoch filtering: drop stale frames from interrupted turns
          if (parsed.data.context_id && parsed.data.context_id !== activeContextId) {
            droppedChunksAfterClear += 1;
            return;
          }
          if (parsed.data.audio) {
            pcmBytes = Buffer.from(parsed.data.audio, 'base64');
          }
          isFinalChunk = parsed.data.final === true || parsed.data.is_final === true;
        }

        if (pcmBytes && pcmBytes.length > 0) {
          if (!firstByteRecorded && firstTextSentAt > 0) {
            firstByteRecorded = true;
            this.opts.telemetry?.onTtsFirstByte?.({
              ttfbMs: Date.now() - firstTextSentAt,
              contextId: activeContextId,
              provider: 'murf-falcon',
            });
          }

          const frames = framer.push(pcmBytes);
          for (const frame of frames) {
            this.queue.put({
              requestId,
              segmentId: activeContextId,
              frame,
              final: false,
            });
          }
        }

        if (isFinalChunk) {
          const tail = framer.flush();
          if (tail) {
            this.queue.put({
              requestId,
              segmentId: activeContextId,
              frame: tail,
              final: true,
            });
          }
          // Do NOT emit END_OF_STREAM here — intermediate FLUSH_SENTINEL segments (e.g. spoken filler
          // followed by the real PMS answer) share this stream. END_OF_STREAM is emitted once after
          // the entire input stream completes.
          finalResolver?.();
        }
      });

      socket.on('close', (code: number, reasonBuf: Buffer) => {
        const reason = reasonBuf?.toString('utf8') ?? '';
        if (code !== 1000 && code !== 1005 && !cleared && !this.abortSignal.aborted) {
          console.warn(
            `[MurfFalconTTS] WebSocket closed unexpectedly (code=${code}${reason ? `, reason=${reason}` : ''})`,
          );
          if (code === 1008 && !providerError) {
            providerError = new Error(
              `Murf Falcon rejected connection (1008): ${reason || 'policy/concurrency limit'}`,
            );
          }
        }
        finalResolver?.();
      });
    };

    attachSocketHandlers(ws);

    try {
      const ensureSocketOpen = async () => {
        if (ws.readyState !== WebSocket.OPEN) {
          ws = await this.openSocket(wsUrl);
          attachSocketHandlers(ws);
          contextConfigured = false;
        }
      };

      const ensureConfigured = async () => {
        await ensureSocketOpen();
        if (!contextConfigured && ws.readyState === WebSocket.OPEN) {
          this.noteProviderRequestId(activeContextId);
          ws.send(JSON.stringify(buildFalconVoiceConfigFrame(this.opts, activeContextId)));
          contextConfigured = true;
        }
      };

      for await (const token of this.input) {
        if (this.abortSignal.aborted || cleared) {
          break;
        }

        if (token === tts.SynthesizeStream.FLUSH_SENTINEL) {
          if (contextConfigured && ws.readyState === WebSocket.OPEN) {
            const donePromise = waitForFinal();
            ws.send(JSON.stringify({ text: '', end: true, context_id: activeContextId }));
            await Promise.race([
              donePromise,
              new Promise<void>((resolve) => setTimeout(resolve, 15_000)),
            ]);
            if (providerError) {
              throw providerError;
            }
            // Rotate context_id cleanly for next segment on the same persistent socket
            activeContextId = `ctx-${randomUUID().slice(0, 10)}`;
            contextConfigured = false;
            firstTextSentAt = 0;
            firstByteRecorded = false;
            framer.clear();
          }
          continue;
        }

        if (typeof token === 'string' && token.length > 0) {
          await ensureConfigured();
          if (firstTextSentAt === 0) {
            firstTextSentAt = Date.now();
            this.markStarted();
          }
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ text: token, context_id: activeContextId }));
          }
        }
      }

      if (!cleared && contextConfigured && ws.readyState === WebSocket.OPEN) {
        const donePromise = waitForFinal();
        ws.send(JSON.stringify({ text: '', end: true, context_id: activeContextId }));
        await Promise.race([
          donePromise,
          new Promise<void>((resolve) => setTimeout(resolve, 15_000)),
        ]);
        if (providerError) {
          throw providerError;
        }
      }

      if (!cleared && !this.abortSignal.aborted) {
        this.queue.put(tts.SynthesizeStream.END_OF_STREAM);
      }
    } finally {
      this.abortSignal.removeEventListener('abort', onAbort);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, 'synthesis complete');
      }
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
}

export class MurfFalconChunkedStream extends tts.ChunkedStream {
  public label = 'murf.FalconTTS';

  constructor(
    text: string,
    private readonly murfTts: MurfFalconTTS,
    connOptions?: APIConnectOptions,
    abortSignal?: AbortSignal,
  ) {
    super(text, murfTts, connOptions, abortSignal);
  }

  protected async run(): Promise<void> {
    const stream = this.murfTts.stream();
    stream.pushText(this.inputText);
    stream.flush();
    stream.endInput();

    for await (const packet of stream) {
      if (this.abortSignal.aborted) {
        stream.close();
        break;
      }
      if (packet !== tts.SynthesizeStream.END_OF_STREAM) {
        this.queue.put(packet);
      }
    }
  }
}

/**
 * Custom TypeScript LiveKit Agents TTS plugin for Murf Falcon 2.1 streaming WebSocket API.
 */
export class MurfFalconTTS extends tts.TTS {
  public label = 'murf.FalconTTS';
  private readonly options: MurfFalconTtsOptions;

  constructor(options: MurfFalconTtsOptions) {
    super(options.sampleRate ?? 24_000, 1, { streaming: true });
    this.options = options;
  }

  public override get model(): string {
    return this.options.model ?? 'falcon-2.1';
  }

  public override get provider(): string {
    return 'murf-falcon';
  }

  public synthesize(
    text: string,
    connOptions?: APIConnectOptions,
    abortSignal?: AbortSignal,
  ): MurfFalconChunkedStream {
    return new MurfFalconChunkedStream(text, this, connOptions, abortSignal);
  }

  public stream(options?: { connOptions?: APIConnectOptions }): MurfFalconSynthesizeStream {
    return new MurfFalconSynthesizeStream(this, this.options, options?.connOptions);
  }
}
