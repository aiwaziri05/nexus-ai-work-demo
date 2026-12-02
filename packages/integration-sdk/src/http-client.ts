import { IntegrationError, isIntegrationError } from '@nexus/contracts';
import type { z } from 'zod';

export interface VendorHttpRequest<TSchema extends z.ZodType> {
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: unknown;
  responseSchema: TSchema;
  correlationId: string;
  timeoutMs: number;
  /** Read operations may retry on timeout/5xx/429; non-idempotent writes MUST NOT retry on timeout. */
  operationMode: 'read' | 'write';
  idempotencyKey?: string;
  maxRetries?: number;
  baseBackoffMs?: number;
  signal?: AbortSignal;
}

export interface VendorHttpResponse<T> {
  data: T;
  httpStatus: number;
  retryCount: number;
  latencyMs: number;
}

function parseRetryAfterSeconds(header: string | null): number | undefined {
  if (!header) {
    return undefined;
  }
  const asNum = Number(header);
  if (Number.isFinite(asNum) && asNum >= 0) {
    return Math.ceil(asNum);
  }
  const parsedDate = Date.parse(header);
  if (!Number.isNaN(parsedDate)) {
    const diffSec = Math.ceil((parsedDate - Date.now()) / 1000);
    return Math.max(1, diffSec);
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class VendorHttpClient {
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = globalThis.fetch) {
    this.fetchImpl = fetchImpl;
  }

  public async request<TSchema extends z.ZodType>(
    req: VendorHttpRequest<TSchema>,
  ): Promise<VendorHttpResponse<z.infer<TSchema>>> {
    const maxRetries = req.maxRetries ?? (req.operationMode === 'read' ? 2 : 1);
    const baseBackoffMs = req.baseBackoffMs ?? 150;
    const startedAt = Date.now();

    let attempt = 0;
    while (true) {
      const timeoutSignal = AbortSignal.timeout(req.timeoutMs);
      const combinedSignal = req.signal
        ? AbortSignal.any([req.signal, timeoutSignal])
        : timeoutSignal;

      const headers: Record<string, string> = {
        Accept: 'application/json',
        'X-Correlation-Id': req.correlationId,
        ...(req.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(req.idempotencyKey ? { 'X-Idempotency-Key': req.idempotencyKey } : {}),
        ...req.headers,
      };

      try {
        const res = await this.fetchImpl(req.url, {
          method: req.method,
          headers,
          body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
          signal: combinedSignal,
        });

        if (!res.ok) {
          const retryAfterSeconds = parseRetryAfterSeconds(res.headers.get('retry-after'));
          const err = await this.normalizeHttpError(res, retryAfterSeconds);

          const canRetryStatus =
            (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) &&
            (req.operationMode === 'read' || res.status === 429);

          if (canRetryStatus && attempt < maxRetries) {
            attempt += 1;
            const delayMs =
              retryAfterSeconds !== undefined
                ? Math.min(retryAfterSeconds * 1000, 3_000)
                : this.computeBackoffMs(baseBackoffMs, attempt);
            await sleep(delayMs);
            continue;
          }

          throw err;
        }

        let json: unknown;
        try {
          json = await res.json();
        } catch (cause) {
          throw new IntegrationError({
            code: 'SCHEMA_DRIFT_ERROR',
            message: 'Upstream vendor returned non-JSON response payload',
            retryable: false,
            upstreamStatus: res.status,
            cause,
          });
        }

        const parsed = req.responseSchema.safeParse(json);
        if (!parsed.success) {
          throw new IntegrationError({
            code: 'SCHEMA_DRIFT_ERROR',
            message: 'Upstream vendor response failed canonical contract validation',
            retryable: false,
            upstreamStatus: res.status,
            details: {
              issues: parsed.error.issues.slice(0, 5).map((issue) => ({
                path: issue.path.join('.'),
                message: issue.message,
              })),
            },
          });
        }

        return {
          data: parsed.data,
          httpStatus: res.status,
          retryCount: attempt,
          latencyMs: Date.now() - startedAt,
        };
      } catch (err) {
        if (isIntegrationError(err)) {
          throw err;
        }

        const isTimeout =
          err instanceof DOMException
            ? err.name === 'TimeoutError' || err.name === 'AbortError'
            : err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');

        if (isTimeout) {
          // NEVER auto-retry write timeouts to prevent duplicate external mutations
          if (req.operationMode === 'read' && attempt < maxRetries) {
            attempt += 1;
            await sleep(this.computeBackoffMs(baseBackoffMs, attempt));
            continue;
          }

          throw new IntegrationError({
            code: 'UPSTREAM_TIMEOUT',
            message: `Upstream vendor request timed out after ${req.timeoutMs}ms`,
            retryable: req.operationMode === 'read',
            cause: err,
          });
        }

        // Network failure (connection refused, DNS error, socket reset)
        if (req.operationMode === 'read' && attempt < maxRetries) {
          attempt += 1;
          await sleep(this.computeBackoffMs(baseBackoffMs, attempt));
          continue;
        }

        throw new IntegrationError({
          code: 'UPSTREAM_UNAVAILABLE',
          message: 'Unable to reach upstream external business system',
          retryable: req.operationMode === 'read',
          cause: err,
        });
      }
    }
  }

  private computeBackoffMs(baseMs: number, attempt: number): number {
    const exp = baseMs * 2 ** (attempt - 1);
    const jitter = Math.floor(Math.random() * baseMs);
    return Math.min(exp + jitter, 2_500);
  }

  private async normalizeHttpError(
    res: Response,
    retryAfterSeconds?: number,
  ): Promise<IntegrationError> {
    let vendorMessage = `Upstream vendor returned HTTP ${res.status}`;
    try {
      const parsed = (await res.json()) as { message?: unknown; error?: unknown };
      if (typeof parsed.message === 'string' && parsed.message.length > 0) {
        vendorMessage = parsed.message;
      } else if (typeof parsed.error === 'string' && parsed.error.length > 0) {
        vendorMessage = parsed.error;
      }
    } catch {
      // Ignore unparseable error body
    }

    if (res.status === 401) {
      return new IntegrationError({
        code: 'AUTH_INVALID_CREDENTIALS',
        message: 'External system rejected integration credentials',
        retryable: false,
        upstreamStatus: res.status,
      });
    }
    if (res.status === 403) {
      return new IntegrationError({
        code: 'PERMISSION_DENIED',
        message: 'External system denied permission for this operation',
        retryable: false,
        upstreamStatus: res.status,
      });
    }
    if (res.status === 404) {
      return new IntegrationError({
        code: 'RESOURCE_NOT_FOUND',
        message: vendorMessage,
        retryable: false,
        upstreamStatus: res.status,
      });
    }
    if (res.status === 409) {
      return new IntegrationError({
        code: 'CONFLICT_UNAVAILABLE',
        message: vendorMessage,
        retryable: false,
        upstreamStatus: res.status,
      });
    }
    if (res.status === 400 || res.status === 422) {
      return new IntegrationError({
        code: 'VALIDATION_ERROR',
        message: vendorMessage,
        retryable: false,
        upstreamStatus: res.status,
      });
    }
    if (res.status === 429) {
      return new IntegrationError({
        code: 'RATE_LIMITED',
        message: 'External system rate limit exceeded',
        retryable: true,
        upstreamStatus: res.status,
        retryAfterSeconds: retryAfterSeconds ?? 1,
      });
    }
    return new IntegrationError({
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'External system is temporarily unavailable',
      retryable: true,
      upstreamStatus: res.status,
    });
  }
}
