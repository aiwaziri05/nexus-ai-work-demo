import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// Fallback pure-JS AudioFrame container when Windows Smart App Control blocks unsigned `.node` DLLs
// (WebSocket traffic to Murf Falcon remains 100% real and unmocked).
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
    return {
      AudioFrame: MockAudioFrame,
      AudioResampler: class {
        push(frame: MockAudioFrame) {
          return [frame];
        }
        flush() {
          return [];
        }
        close() {}
      },
      AudioResamplerQuality: { MEDIUM: 1 },
      combineAudioFrames: (frames: MockAudioFrame[]) => frames[0],
    };
  }
});

import { initializeLogger, tts } from '@livekit/agents';
import { MurfFalconTTS } from './index.js';

const rootEnvPath = resolve(import.meta.dirname, '..', '..', '..', '.env');
if (existsSync(rootEnvPath)) {
  process.loadEnvFile(rootEnvPath);
}

const murfKey = process.env.MURF_API_KEY?.trim() ?? '';
const hasMurfKey = murfKey.length > 10 && !murfKey.toLowerCase().includes('replace');

/**
 * Opt-in LIVE Murf Falcon WebSocket TTS verification.
 * Add MURF_API_KEY to .env and run: pnpm test:sandbox:murf
 */
describe.skipIf(!hasMurfKey)('LIVE Murf Falcon TTS WebSocket Sandbox', () => {
  beforeAll(() => {
    initializeLogger({ pretty: false, level: 'silent' });
  });

  it('synthesizes real streaming PCM audio via Murf Falcon and measures TTFB', async () => {
    let measuredTtfbMs = -1;
    const falcon = new MurfFalconTTS({
      apiKey: murfKey,
      wsUrl: process.env.MURF_FALCON_WS_URL || 'wss://global.api.murf.ai/v1/speech/stream-input',
      model: 'falcon-2.1',
      voiceId: 'Judith',
      style: 'Conversational',
      sampleRate: 24_000,
      telemetry: {
        onTtsFirstByte: ({ ttfbMs }) => {
          measuredTtfbMs = ttfbMs;
        },
      },
    });

    const stream = falcon.stream();
    stream.pushText('Hello! Welcome to Lagoon Grand Hotel. How may I assist you today?');
    stream.flush();
    stream.endInput();

    let totalFrames = 0;
    for await (const packet of stream) {
      if (packet !== tts.SynthesizeStream.END_OF_STREAM) {
        totalFrames += 1;
      }
    }

    console.log(`[LIVE MURF FALCON] Frames: ${totalFrames}, TTFB: ${measuredTtfbMs}ms`);
    expect(totalFrames).toBeGreaterThan(5);
    expect(measuredTtfbMs).toBeGreaterThan(0);
  });
});
