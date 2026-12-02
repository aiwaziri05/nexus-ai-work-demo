import type { NormalizedErrorCode } from './errors.js';

export const DOMAIN_CATEGORIES = ['hotel', 'clinic', 'logistics', 'real_estate'] as const;
export type DomainCategory = (typeof DOMAIN_CATEGORIES)[number];

export type CapabilityStatus =
  | {
      supported: true;
      mode: 'read' | 'write';
      idempotent: boolean;
      notes?: string;
    }
  | {
      supported: false;
      mode: 'read' | 'write';
      reason: string;
    };

export type CapabilityMap = Record<string, CapabilityStatus>;

export interface ExecutionContext {
  tenantId: string;
  integrationId: string;
  correlationId: string;
  idempotencyKey?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Optional test/harness fault header forwarded only to simulated adapters */
  simulatedFault?: string;
}

export interface HealthCheckResult {
  healthy: boolean;
  latencyMs: number;
  checkedAt: string;
  details?: string;
  errorCode?: NormalizedErrorCode;
}

export interface IntegrationAdapter<TCredential = unknown, TConfig = Record<string, unknown>> {
  readonly vendorKey: string;
  readonly domain: DomainCategory;
  /**
   * Explicitly distinguishes test/simulated harnesses (`true`) from genuine third-party
   * production integrations (`false`). Must never be misrepresented.
   */
  readonly isSimulated: boolean;
  readonly apiVersion: string;

  getCapabilities(): CapabilityMap;
  validateCredentials(
    credential: TCredential,
    config: TConfig,
    ctx: ExecutionContext,
  ): Promise<HealthCheckResult>;
  healthCheck(
    credential: TCredential,
    config: TConfig,
    ctx: ExecutionContext,
  ): Promise<HealthCheckResult>;
}

export interface OperationExecutionEnvelope<T = unknown> {
  operation: string;
  vendorKey: string;
  isSimulated: boolean;
  correlationId: string;
  idempotencyReplayed: boolean;
  auditLogId: string;
  data: T;
}
