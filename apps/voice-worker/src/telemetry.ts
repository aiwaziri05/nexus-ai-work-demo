import type { VoiceTelemetrySink } from '@nexus/voice-murf';

export interface VoiceLatencySummary {
  sttFinalP50Ms: number | null;
  sttFinalP95Ms: number | null;
  orchestratorTurnP50Ms: number | null;
  orchestratorTurnP95Ms: number | null;
  ttsTtfbP50Ms: number | null;
  ttsTtfbP95Ms: number | null;
  bargeInStopP95Ms: number | null;
  totalTurns: number;
  bargeInCount: number;
  reconnectCount: number;
  murfSttSeconds: number;
  murfTtsChars: number;
}

export interface RecordedTranscriptEntry {
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: string;
}

function pct(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? null;
}

export class VoiceLatencyTracker implements VoiceTelemetrySink {
  private readonly sttFinalMs: number[] = [];
  private readonly orchestratorTurnMs: number[] = [];
  private readonly ttsTtfbMs: number[] = [];
  private readonly bargeInStopMs: number[] = [];
  private readonly transcript: RecordedTranscriptEntry[] = [];
  private reconnectCount = 0;
  private murfSttSeconds = 0;
  private murfTtsChars = 0;

  public onSttFinal(metrics: { latencyMs: number; transcriptLength?: number }): void {
    this.sttFinalMs.push(metrics.latencyMs);
    // Estimate spoken audio window conservatively from transcript length (~14 chars/sec) with 1s floor
    const chars = metrics.transcriptLength ?? 14;
    this.murfSttSeconds += Math.max(1, Number((chars / 14).toFixed(2)));
  }

  public onTtsFirstByte(metrics: { ttfbMs: number }): void {
    this.ttsTtfbMs.push(metrics.ttfbMs);
  }

  public onBargeInClear(metrics: { stopLatencyMs: number }): void {
    this.bargeInStopMs.push(metrics.stopLatencyMs);
  }

  public onSocketReconnect(): void {
    this.reconnectCount += 1;
  }

  public recordOrchestratorTurn(latencyMs: number): void {
    this.orchestratorTurnMs.push(latencyMs);
  }

  public recordTtsChars(text: string): void {
    const trimmed = text.trim();
    if (trimmed.length > 0) {
      this.murfTtsChars += trimmed.length;
    }
  }

  public recordTranscript(role: 'user' | 'assistant' | 'system', text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.transcript.push({
      role,
      text: trimmed,
      timestamp: new Date().toISOString(),
    });
  }

  public getTranscript(): RecordedTranscriptEntry[] {
    return [...this.transcript];
  }

  public getMeteredUsage(): { murfSttSeconds: number; murfTtsChars: number } {
    return {
      murfSttSeconds: Number(this.murfSttSeconds.toFixed(2)),
      murfTtsChars: this.murfTtsChars,
    };
  }

  public getSummary(): VoiceLatencySummary {
    return {
      sttFinalP50Ms: pct(this.sttFinalMs, 50),
      sttFinalP95Ms: pct(this.sttFinalMs, 95),
      orchestratorTurnP50Ms: pct(this.orchestratorTurnMs, 50),
      orchestratorTurnP95Ms: pct(this.orchestratorTurnMs, 95),
      ttsTtfbP50Ms: pct(this.ttsTtfbMs, 50),
      ttsTtfbP95Ms: pct(this.ttsTtfbMs, 95),
      bargeInStopP95Ms: pct(this.bargeInStopMs, 95),
      totalTurns: this.orchestratorTurnMs.length,
      bargeInCount: this.bargeInStopMs.length,
      reconnectCount: this.reconnectCount,
      murfSttSeconds: Number(this.murfSttSeconds.toFixed(2)),
      murfTtsChars: this.murfTtsChars,
    };
  }
}
