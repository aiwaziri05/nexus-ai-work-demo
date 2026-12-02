import { IntegrationError } from '@nexus/contracts';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  now?: () => number;
}

interface BreakerEntry {
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: number;
}

export class CircuitBreakerRegistry {
  private readonly entries = new Map<string, BreakerEntry>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 5;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.now = options.now ?? (() => Date.now());
  }

  public getState(key: string): CircuitState {
    const entry = this.entries.get(key);
    if (!entry) {
      return 'CLOSED';
    }
    if (entry.state === 'OPEN' && this.now() - entry.openedAt >= this.cooldownMs) {
      entry.state = 'HALF_OPEN';
    }
    return entry.state;
  }

  public assertAllowed(key: string): void {
    const state = this.getState(key);
    if (state === 'OPEN') {
      throw new IntegrationError({
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'Integration circuit breaker is open due to repeated upstream failures',
        retryable: true,
        details: { circuitState: 'OPEN' },
      });
    }
  }

  public recordSuccess(key: string): void {
    this.entries.set(key, {
      state: 'CLOSED',
      consecutiveFailures: 0,
      openedAt: 0,
    });
  }

  public recordFailure(key: string): CircuitState {
    const current = this.entries.get(key) ?? {
      state: 'CLOSED' as CircuitState,
      consecutiveFailures: 0,
      openedAt: 0,
    };

    const nextFailures = current.consecutiveFailures + 1;
    if (current.state === 'HALF_OPEN' || nextFailures >= this.failureThreshold) {
      const opened: BreakerEntry = {
        state: 'OPEN',
        consecutiveFailures: nextFailures,
        openedAt: this.now(),
      };
      this.entries.set(key, opened);
      return 'OPEN';
    }

    const updated: BreakerEntry = {
      state: 'CLOSED',
      consecutiveFailures: nextFailures,
      openedAt: 0,
    };
    this.entries.set(key, updated);
    return 'CLOSED';
  }

  public reset(key?: string): void {
    if (key) {
      this.entries.delete(key);
    } else {
      this.entries.clear();
    }
  }
}
