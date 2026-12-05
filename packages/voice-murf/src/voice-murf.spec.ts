import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// On Windows hosts with Smart App Control blocking unsigned native `.node` binaries,
// provide a pure-JS AudioFrame/AudioResampler fallback for unit tests while Linux/Docker CI
// executes against the real `@livekit/rtc-node` native binding.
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

import { initializeLogger, stt, tts } from '@livekit/agents';
import { AudioFrame } from '@livekit/rtc-node';
import { WebSocketServer } from 'ws';
import {
  MurfFalconTTS,
  MurfFinchSTT,
  NIGERIAN_ENGLISH_HOTEL_CORPUS,
  PcmFrameBuffer,
  buildFalconClearFrame,
  buildFalconVoiceConfigFrame,
  computeWordErrorRate,
  evaluateNigerianEnglishBenchmark,
} from './index.js';

describe('@nexus/voice-murf (Murf Finch STT + Murf Falcon TTS + Nigerian English Benchmark)', () => {
  let sttServer: WebSocketServer;
  let ttsServer: WebSocketServer;
  let sttUrl = '';
  let ttsUrl = '';
  let sttBinaryBytesReceived = 0;
  let sttApiKeyHeader = '';
  let ttsFramesReceived: Array<Record<string, unknown>> = [];
  let ttsClearReceived = false;

  beforeAll(async () => {
    initializeLogger({ pretty: false, level: 'silent' });

    // Mock Murf Finch STT WebSocket server
    sttServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => sttServer.once('listening', resolve));
    const sttAddr = sttServer.address() as AddressInfo;
    sttUrl = `ws://127.0.0.1:${sttAddr.port}/v1/transcription/stream-input`;

    sttServer.on('connection', (ws, req) => {
      sttApiKeyHeader = String(req.headers['api-key'] ?? '');
      let chunks = 0;
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          sttBinaryBytesReceived += buf.length;
          chunks += 1;
          if (chunks === 1) {
            ws.send(
              JSON.stringify({
                type: 'partial',
                transcript: 'Do you have a deluxe room',
                request_id: 'finch-req-1',
              }),
            );
          }
        } else {
          const msg = JSON.parse(data.toString()) as { type?: string };
          if (msg.type === 'Finalize') {
            ws.send(
              JSON.stringify({
                type: 'final',
                transcript: 'Do you have a deluxe room in Lekki for Friday?',
                confidence: 0.94,
                request_id: 'finch-req-1',
                rawEvent: {
                  type: 'TurnInfo',
                  event: 'EndOfTurn',
                  words: [
                    { word: 'deluxe', start: 0.2, end: 0.5, language: 'en', confidence: 0.99 },
                    { word: 'room', start: 0.5, end: 0.8, language: 'en', confidence: 0.99 },
                  ],
                },
              }),
            );
          }
        }
      });
    });

    // Mock Murf Falcon TTS WebSocket server
    ttsServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => ttsServer.once('listening', resolve));
    const ttsAddr = ttsServer.address() as AddressInfo;
    ttsUrl = `ws://127.0.0.1:${ttsAddr.port}/v1/speech/stream-input`;

    ttsServer.on('connection', (ws) => {
      let currentContext = '';
      let slowTimer: NodeJS.Timeout | null = null;

      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          voice_config?: Record<string, unknown>;
          context_id?: string;
          text?: string;
          end?: boolean;
          clear?: boolean;
        };
        ttsFramesReceived.push(msg);

        if (msg.clear) {
          ttsClearReceived = true;
          if (slowTimer) {
            clearTimeout(slowTimer);
            slowTimer = null;
          }
          // Send stale frame for old context_id to verify client drops it!
          ws.send(
            JSON.stringify({
              audio: Buffer.alloc(1920, 7).toString('base64'),
              context_id: msg.context_id,
              final: false,
            }),
          );
          return;
        }

        if (msg.context_id) {
          currentContext = msg.context_id;
        }

        if (msg.text && msg.text.includes('BARGE_IN_SLOW')) {
          // Stream audio slowly so caller can interrupt mid-turn
          const pcm = Buffer.alloc(1920, 2); // 40ms @ 24kHz 16-bit mono
          ws.send(JSON.stringify({ audio: pcm.toString('base64'), context_id: currentContext, final: false }));
          slowTimer = setTimeout(() => {
            if (ws.readyState === ws.OPEN) {
              ws.send(JSON.stringify({ audio: pcm.toString('base64'), context_id: currentContext, final: true }));
            }
          }, 500);
          return;
        }

        if (msg.end) {
          // Send 2 chunks split on an odd byte boundary (961 + 959 = 1920 bytes = 2x 20ms frames)
          const fullPcm = Buffer.alloc(1920);
          for (let i = 0; i < 960; i += 1) {
            fullPcm.writeInt16LE(i % 1000, i * 2);
          }
          ws.send(
            JSON.stringify({
              audio: fullPcm.subarray(0, 961).toString('base64'),
              context_id: currentContext,
              final: false,
            }),
          );
          ws.send(
            JSON.stringify({
              audio: fullPcm.subarray(961).toString('base64'),
              context_id: currentContext,
              final: true,
            }),
          );
        }
      });

      ws.on('close', () => {
        if (slowTimer) clearTimeout(slowTimer);
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => sttServer.close(() => resolve()));
    await new Promise<void>((resolve) => ttsServer.close(() => resolve()));
  });

  it('aligns odd-byte PCM splits cleanly onto 20ms 16-bit AudioFrame boundaries', () => {
    const framer = new PcmFrameBuffer(24_000, 1, 20); // 480 samples = 960 bytes/frame
    const part1 = framer.push(Buffer.alloc(501));
    expect(part1).toHaveLength(0);
    expect(framer.bufferedBytes).toBe(501);

    const part2 = framer.push(Buffer.alloc(459)); // total 960 bytes = 1 exact frame
    expect(part2).toHaveLength(1);
    expect(part2[0]?.samplesPerChannel).toBe(480);
    expect(framer.bufferedBytes).toBe(0);

    // Trailing partial chunk pads cleanly on flush without throwing
    framer.push(Buffer.alloc(11));
    const tail = framer.flush();
    expect(tail).not.toBeNull();
    expect(tail?.samplesPerChannel).toBe(6);
  });

  it('enforces Murf Falcon sibling context_id and standalone clear frame wire format', () => {
    const cfgFrame = buildFalconVoiceConfigFrame(
      { voiceId: 'en-GB-ruby', locale: 'en-GB', style: 'Conversational', rate: 0, pitch: 0 },
      'ctx-turn-1',
    );
    expect(cfgFrame.context_id).toBe('ctx-turn-1');
    expect((cfgFrame.voice_config as Record<string, unknown>).context_id).toBeUndefined();

    const clearFrame = buildFalconClearFrame('ctx-turn-1');
    expect(clearFrame).toEqual({ clear: true, context_id: 'ctx-turn-1' });
    expect('text' in clearFrame).toBe(false);
  });

  it('streams binary PCM through MurfFinchSTT and emits START -> INTERIM -> FINAL -> END events', async () => {
    sttBinaryBytesReceived = 0;
    let recordedFinalLatency = -1;

    const finch = new MurfFinchSTT({
      apiKey: 'murf-test-key',
      wsUrl: sttUrl,
      model: 'finch_global_1.0',
      sampleRate: 16_000,
      telemetry: {
        onSttFinal: ({ latencyMs }) => {
          recordedFinalLatency = latencyMs;
        },
      },
    });

    const stream = finch.stream();
    const audioFrame = new AudioFrame(new Int16Array(320), 16_000, 1, 320); // 20ms @ 16kHz
    stream.pushFrame(audioFrame);
    stream.flush();
    stream.endInput();

    const events: stt.SpeechEvent[] = [];
    for await (const ev of stream) {
      events.push(ev);
    }

    expect(sttApiKeyHeader).toBe('murf-test-key');
    expect(sttBinaryBytesReceived).toBeGreaterThanOrEqual(640);
    expect(events.map((e) => e.type)).toEqual([
      stt.SpeechEventType.START_OF_SPEECH,
      stt.SpeechEventType.INTERIM_TRANSCRIPT,
      stt.SpeechEventType.FINAL_TRANSCRIPT,
      stt.SpeechEventType.END_OF_SPEECH,
    ]);
    expect(events[2]?.alternatives?.[0]?.text).toBe(
      'Do you have a deluxe room in Lekki for Friday?',
    );
    expect(recordedFinalLatency).toBeGreaterThanOrEqual(0);
  });

  it('streams text through MurfFalconTTS, aligns PCM frames, and clears cleanly on barge-in', async () => {
    ttsFramesReceived = [];
    let ttfbMs = -1;

    const falcon = new MurfFalconTTS({
      apiKey: 'murf-test-key',
      wsUrl: ttsUrl,
      voiceId: 'en-GB-ruby',
      locale: 'en-GB',
      sampleRate: 24_000,
      telemetry: {
        onTtsFirstByte: (m) => {
          ttfbMs = m.ttfbMs;
        },
      },
    });

    const stream = falcon.stream();
    stream.pushText('One moment while I check our system.');
    stream.flush();
    stream.pushText('Verified room availability for Friday.');
    stream.flush();
    stream.endInput();

    const frames: AudioFrame[] = [];
    let endOfStreamCount = 0;
    for await (const item of stream) {
      if (item === tts.SynthesizeStream.END_OF_STREAM) {
        endOfStreamCount += 1;
      } else {
        frames.push(item.frame);
      }
    }

    // Both segments (filler + real reply) must produce audio frames with only ONE final END_OF_STREAM
    expect(frames).toHaveLength(4);
    expect(endOfStreamCount).toBe(1);
    expect(frames[0]?.sampleRate).toBe(24_000);
    expect(ttfbMs).toBeGreaterThanOrEqual(0);
    expect(ttsFramesReceived[0]).toHaveProperty('voice_config');
    expect(ttsFramesReceived[0]).toHaveProperty('context_id');

    // Test barge-in interruption (< 350ms stop time + clear: true sent)
    ttsClearReceived = false;
    let bargeInStopMs = 9_999;
    const bargeFalcon = new MurfFalconTTS({
      apiKey: 'murf-test-key',
      wsUrl: ttsUrl,
      telemetry: {
        onBargeInClear: (m) => {
          bargeInStopMs = m.stopLatencyMs;
        },
      },
    });

    const bargeStream = bargeFalcon.stream();
    bargeStream.pushText('BARGE_IN_SLOW speaking a long hotel policy...');
    bargeStream.flush();

    let receivedBeforeInterrupt = 0;
    for await (const item of bargeStream) {
      if (item !== tts.SynthesizeStream.END_OF_STREAM) {
        receivedBeforeInterrupt += 1;
        // Caller interrupts immediately after hearing first frame
        bargeStream.close();
        break;
      }
    }

    await new Promise((r) => setTimeout(r, 80));
    expect(receivedBeforeInterrupt).toBe(1);
    expect(ttsClearReceived).toBe(true);
    expect(bargeInStopMs).toBeLessThan(350);
  });

  it('evaluates the 30-utterance Nigerian English benchmark corpus and computes WER & gate verdicts', () => {
    expect(NIGERIAN_ENGLISH_HOTEL_CORPUS).toHaveLength(30);
    expect(computeWordErrorRate('hello world', 'hello world')).toBe(0);
    expect(computeWordErrorRate('deluxe room in lekki', 'deluxe room in lucky')).toBe(0.25);

    // Perfect transcription -> GO
    const goReport = evaluateNigerianEnglishBenchmark(
      NIGERIAN_ENGLISH_HOTEL_CORPUS.map((p) => ({
        promptId: p.id,
        hypothesisText: p.referenceText,
        sttLatencyMs: 320,
      })),
    );
    expect(goReport.totalPrompts).toBe(30);
    expect(goReport.averageWer).toBe(0);
    expect(goReport.criticalEntityAccuracy).toBe(1);
    expect(goReport.p50SttLatencyMs).toBe(320);
    expect(goReport.gateDecision).toBe('GO');

    // Heavily degraded recognition -> ESCALATE_FALLBACK_STT
    const failReport = evaluateNigerianEnglishBenchmark(
      NIGERIAN_ENGLISH_HOTEL_CORPUS.map((p) => ({
        promptId: p.id,
        hypothesisText: 'garbled unrecognizable speech',
        sttLatencyMs: 750,
      })),
    );
    expect(failReport.gateDecision).toBe('ESCALATE_FALLBACK_STT');
    expect(failReport.criticalEntityAccuracy).toBe(0);
  });
});
