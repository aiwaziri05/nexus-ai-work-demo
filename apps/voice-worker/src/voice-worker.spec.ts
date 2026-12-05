import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Pure-JS AudioFrame/AudioResampler fallback when Windows Smart App Control blocks unsigned `.node` binaries
vi.mock('@livekit/rtc-node', async (importOriginal) => {
  try {
    return await importOriginal<typeof import('@livekit/rtc-node')>();
  } catch {
    class MockAudioFrame {
      constructor(
        public readonly data: Int16Array,
        public readonly sampleRate: number,
        public readonly channels: number,
        public readonly samplesPerChannel: number,
      ) {}
    }
    class MockAudioResampler {
      push(frame: MockAudioFrame) {
        return [frame];
      }
      flush() {
        return [];
      }
      close() {}
    }
    return {
      AudioFrame: MockAudioFrame,
      AudioResampler: MockAudioResampler,
      AudioResamplerQuality: { MEDIUM: 1 },
      combineAudioFrames: (frames: MockAudioFrame[]) => frames[0],
    };
  }
});

import { initializeLogger, llm, stt, tts } from '@livekit/agents';
import { AudioFrame } from '@livekit/rtc-node';
import { MurfSpeechProviderFactory } from '@nexus/voice-murf';
import { WebSocketServer } from 'ws';
import {
  FORBIDDEN_VOICE_WORKER_ENV_KEYS,
  assertNoForbiddenSecretsInConfig,
  voiceWorkerEnvSchema,
} from './config.js';
import { CoreApiClient } from './core-api.client.js';
import { NexusApiLlm, isLikelyBackgroundNoise } from './nexus-api.llm.js';
import { VoiceLatencyTracker } from './telemetry.js';

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

describe('@nexus/voice-worker (LiveKit Node.js + Murf Finch/Falcon + Core API Bridge)', () => {
  let apiServer: Server;
  let apiUrl = '';
  let sttServer: WebSocketServer;
  let ttsServer: WebSocketServer;
  let sttUrl = '';
  let ttsUrl = '';
  let simulateSlowToolDelayMs = 0;

  beforeAll(async () => {
    initializeLogger({ pretty: false, level: 'silent' });

    apiServer = createServer(async (req, res) => {
      const body = await readJson(req);
      const url = req.url ?? '';

      if (url.endsWith('/sessions')) {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            sessionId: '11111111-1111-4111-8111-111111111111',
            status: 'ACTIVE',
            channel: body.channel ?? 'WEBRTC',
            agentConfigId: '22222222-2222-4222-8222-222222222222',
            greetingText: 'Welcome to Lagoon Grand Hotel!',
            consentDisclosure: 'You are speaking with our AI assistant.',
            murfVoiceId: 'en-GB-ruby',
            murfSttModel: 'finch_global_1.0',
            escalationPhone: '+2348001234567',
          }),
        );
        return;
      }

      if (url.endsWith('/turns/stream')) {
        if (simulateSlowToolDelayMs > 0) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.write(
            `event: tool_start\ndata: ${JSON.stringify({ toolName: 'hotel_check_availability', operation: 'hotel.checkAvailability' })}\n\n`,
          );
          await new Promise((r) => setTimeout(r, simulateSlowToolDelayMs));
          const reply =
            'We have two Deluxe King rooms available this Friday at 125,000 Naira per night.';
          res.write(`event: delta\ndata: ${JSON.stringify({ text: 'We have two Deluxe King rooms ' })}\n\n`);
          res.write(
            `event: delta\ndata: ${JSON.stringify({ text: 'available this Friday at 125,000 Naira per night.' })}\n\n`,
          );
          res.write(
            `event: done\ndata: ${JSON.stringify({
              sessionId: '11111111-1111-4111-8111-111111111111',
              status: 'ACTIVE',
              reply,
              usage: { inputTokens: 95, outputTokens: 24 },
            })}\n\n`,
          );
          res.end();
          return;
        }
        const msg = String(body.message ?? '').toLowerCase();
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        if (msg.includes('front desk')) {
          const reply = 'Transferring you to our front desk now.';
          res.write(`event: delta\ndata: ${JSON.stringify({ text: reply })}\n\n`);
          res.write(
            `event: done\ndata: ${JSON.stringify({
              sessionId: '11111111-1111-4111-8111-111111111111',
              status: 'ESCALATED',
              reply,
              escalation: {
                reason: 'USER_REQUESTED_HUMAN',
                escalationPhone: '+2348001234567',
              },
              usage: { inputTokens: 60, outputTokens: 15 },
            })}\n\n`,
          );
          res.end();
          return;
        }
        const reply = 'Check-in starts at 3:00 PM and our rooftop pool is open until 10:00 PM.';
        res.write(`event: delta\ndata: ${JSON.stringify({ text: 'Check-in starts at 3:00 PM ' })}\n\n`);
        res.write(`event: delta\ndata: ${JSON.stringify({ text: 'and our rooftop pool is open until 10:00 PM.' })}\n\n`);
        res.write(
          `event: done\ndata: ${JSON.stringify({
            sessionId: '11111111-1111-4111-8111-111111111111',
            status: 'ACTIVE',
            reply,
            usage: { inputTokens: 80, outputTokens: 18 },
          })}\n\n`,
        );
        res.end();
        return;
      }

      if (url.endsWith('/turns')) {
        if (simulateSlowToolDelayMs > 0) {
          await new Promise((r) => setTimeout(r, simulateSlowToolDelayMs));
        }
        const msg = String(body.message ?? '').toLowerCase();
        if (msg.includes('front desk')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              sessionId: '11111111-1111-4111-8111-111111111111',
              status: 'ESCALATED',
              reply: 'Transferring you to our front desk now.',
              escalation: {
                reason: 'USER_REQUESTED_HUMAN',
                escalationPhone: '+2348001234567',
              },
              usage: { inputTokens: 60, outputTokens: 15 },
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            sessionId: '11111111-1111-4111-8111-111111111111',
            status: 'ACTIVE',
            reply: 'We have two Deluxe King rooms available this Friday at 125,000 Naira per night.',
            usage: { inputTokens: 95, outputTokens: 24 },
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
    apiUrl = `http://127.0.0.1:${(apiServer.address() as AddressInfo).port}`;

    sttServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => sttServer.once('listening', resolve));
    sttUrl = `ws://127.0.0.1:${(sttServer.address() as AddressInfo).port}/v1/transcription/stream-input`;
    sttServer.on('connection', (ws) => {
      ws.on('message', (data, isBinary) => {
        if (!isBinary) {
          ws.send(
            JSON.stringify({
              type: 'final',
              transcript: 'Do you have a deluxe king room available this Friday?',
              confidence: 0.96,
            }),
          );
        }
      });
    });

    ttsServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => ttsServer.once('listening', resolve));
    ttsUrl = `ws://127.0.0.1:${(ttsServer.address() as AddressInfo).port}/v1/speech/stream-input`;
    ttsServer.on('connection', (ws) => {
      let ctxId = '';
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { context_id?: string; end?: boolean };
        if (msg.context_id) ctxId = msg.context_id;
        if (msg.end) {
          const pcm = Buffer.alloc(1920, 1);
          ws.send(JSON.stringify({ audio: pcm.toString('base64'), context_id: ctxId, final: true }));
        }
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await new Promise<void>((resolve) => sttServer.close(() => resolve()));
    await new Promise<void>((resolve) => ttsServer.close(() => resolve()));
  });

  it('enforces strict process secret isolation (zero DB, KMS, Gemini, or PMS keys in voice-worker config)', () => {
    const parsed = voiceWorkerEnvSchema.parse({
      CORE_API_URL: apiUrl,
      MURF_API_KEY: 'murf-test-key',
      DATABASE_URL: 'postgresql://should-be-stripped',
      LOCAL_KMS_MASTER_KEY_BASE64: 'should-be-stripped',
      GEMINI_API_KEY: 'should-be-stripped',
    });

    for (const forbidden of FORBIDDEN_VOICE_WORKER_ENV_KEYS) {
      expect(forbidden in parsed).toBe(false);
    }
    expect(() => assertNoForbiddenSecretsInConfig(parsed as Record<string, unknown>)).not.toThrow();
  });

  it('executes full voice loop (MurfFinchSTT -> NexusApiLlm -> MurfFalconTTS) with filler on slow tool calls and escalation hook', async () => {
    const tracker = new VoiceLatencyTracker();
    const coreApi = new CoreApiClient({ baseUrl: apiUrl, bearerToken: 'scoped-voice-jwt' });
    const session = await coreApi.bootstrapSession({
      tenantId: '33333333-3333-4333-8333-333333333333',
      channel: 'WEBRTC',
    });

    const speechFactory = new MurfSpeechProviderFactory({
      apiKey: 'murf-test-key',
      finchWsUrl: sttUrl,
      falconWsUrl: ttsUrl,
      telemetry: tracker,
    });

    // 1. Caller speaks -> MurfFinchSTT produces final transcript
    const sttStream = speechFactory.createStt({ model: session.murfSttModel }).stream();
    sttStream.pushFrame(new AudioFrame(new Int16Array(320), 16_000, 1, 320));
    sttStream.flush();
    sttStream.endInput();

    let callerTranscript = '';
    for await (const ev of sttStream) {
      if (ev.type === stt.SpeechEventType.FINAL_TRANSCRIPT) {
        callerTranscript = ev.alternatives?.[0]?.text ?? '';
      }
    }
    expect(callerTranscript).toContain('deluxe king room');

    // 2. Transcript -> NexusApiLlm (with slow PMS delay triggering spoken filler!)
    simulateSlowToolDelayMs = 220;
    let escalatedReason = '';
    const nexusLlm = new NexusApiLlm({
      coreApi,
      tenantId: '33333333-3333-4333-8333-333333333333',
      sessionId: session.sessionId,
      fillerDelayMs: 100,
      tracker,
      onEscalation: (esc) => {
        escalatedReason = esc.reason;
      },
    });

    const chatCtx = llm.ChatContext.empty();
    chatCtx.addMessage({ role: 'user', content: callerTranscript });

    const chunks: string[] = [];
    for await (const chunk of nexusLlm.chat({ chatCtx })) {
      if (chunk.delta?.content) {
        chunks.push(chunk.delta.content);
      }
    }

    expect(chunks.length).toBe(3); // [tool-only ack, delta 1, delta 2]
    expect(chunks[0]).toContain('One moment');
    expect(chunks.slice(1).join('')).toContain('125,000 Naira');

    // Fast non-tool streaming turn emits ZERO filler and streams deltas directly
    simulateSlowToolDelayMs = 0;
    const fastCtx = llm.ChatContext.empty();
    fastCtx.addMessage({ role: 'user', content: 'What time is check-in?' });
    const fastChunks: string[] = [];
    for await (const chunk of nexusLlm.chat({ chatCtx: fastCtx })) {
      if (chunk.delta?.content) {
        fastChunks.push(chunk.delta.content);
      }
    }
    expect(fastChunks.join('')).toContain('3:00 PM');
    expect(fastChunks.join('')).not.toContain('One moment');

    // Background noise artifacts are silently suppressed
    expect(isLikelyBackgroundNoise('um')).toBe(true);
    expect(isLikelyBackgroundNoise('...')).toBe(true);
    expect(isLikelyBackgroundNoise('yes')).toBe(false);
    expect(isLikelyBackgroundNoise('no')).toBe(false);
    const noiseCtx = llm.ChatContext.empty();
    noiseCtx.addMessage({ role: 'user', content: 'hmm.' });
    const noiseChunks: string[] = [];
    for await (const chunk of nexusLlm.chat({ chatCtx: noiseCtx })) {
      if (chunk.delta?.content) {
        noiseChunks.push(chunk.delta.content);
      }
    }
    expect(noiseChunks.length).toBe(0);

    // 3. Reply -> MurfFalconTTS produces aligned 24 kHz PCM frames
    const ttsStream = speechFactory.createTts({ voiceId: session.murfVoiceId }).stream();
    for (const part of chunks) {
      ttsStream.pushText(part);
    }
    ttsStream.flush();
    ttsStream.endInput();

    const audioFrames: AudioFrame[] = [];
    for await (const packet of ttsStream) {
      if (packet !== tts.SynthesizeStream.END_OF_STREAM) {
        audioFrames.push(packet.frame);
      }
    }
    expect(audioFrames.length).toBeGreaterThanOrEqual(2);
    expect(audioFrames[0]?.sampleRate).toBe(24_000);

    // 4. Escalation callback fires cleanly
    simulateSlowToolDelayMs = 0;
    const escCtx = llm.ChatContext.empty();
    escCtx.addMessage({ role: 'user', content: 'Please transfer me to the front desk' });
    await nexusLlm.chat({ chatCtx: escCtx }).collect();
    expect(escalatedReason).toBe('USER_REQUESTED_HUMAN');

    const summary = tracker.getSummary();
    expect(summary.totalTurns).toBe(3);
    expect(summary.sttFinalP50Ms).not.toBeNull();
    expect(summary.ttsTtfbP50Ms).not.toBeNull();
    expect(summary.murfTtsChars).toBeGreaterThan(20);
    expect(summary.murfSttSeconds).toBeGreaterThanOrEqual(1);
    expect(tracker.getTranscript().length).toBeGreaterThanOrEqual(4);
  });
});
