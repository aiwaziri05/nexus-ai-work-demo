import type { stt, tts } from '@livekit/agents';

export interface VoiceTelemetrySink {
  onSttFinal?(metrics: { latencyMs: number; transcriptLength: number; provider: string }): void;
  onTtsFirstByte?(metrics: { ttfbMs: number; contextId: string; provider: string }): void;
  onBargeInClear?(metrics: { stopLatencyMs: number; clearedContextId: string; droppedChunks: number }): void;
  onSocketReconnect?(metrics: { component: 'stt' | 'tts'; attempt: number }): void;
}

/**
 * Provider-agnostic speech factory boundary (ADR-002).
 * Murf (Finch STT + Falcon TTS) is the mandatory initial implementation; if a future tenant
 * or market requires a fallback STT/TTS provider, it plugs in behind this interface without
 * modifying `apps/voice-worker` orchestration or `apps/api`.
 */
export interface SpeechProviderFactory {
  readonly providerName: string;
  createStt(options: { model: string; language?: string }): stt.STT;
  createTts(options: { voiceId: string; model?: string; locale?: string; style?: string }): tts.TTS;
}
