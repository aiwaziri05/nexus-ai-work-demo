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
  private reconnectCount = 0;

  public onSttFinal(metrics: { latencyMs: number }): void {
    this.sttFinalMs.push(metrics.latencyMs);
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
    };
  }
}
