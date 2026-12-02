export const NORMALIZED_ERROR_CODES = [
  'AUTH_INVALID_CREDENTIALS',
  'AUTH_EXPIRED_TOKEN',
  'PERMISSION_DENIED',
  'CAPABILITY_NOT_SUPPORTED',
  'VALIDATION_ERROR',
  'RESOURCE_NOT_FOUND',
  'CONFLICT_UNAVAILABLE',
  'IDEMPOTENCY_CONFLICT',
  'RATE_LIMITED',
  'UPSTREAM_TIMEOUT',
  'UPSTREAM_UNAVAILABLE',
  'SCHEMA_DRIFT_ERROR',
  'INTERNAL_ERROR',
] as const;

export type NormalizedErrorCode = (typeof NORMALIZED_ERROR_CODES)[number];

export const ERROR_CODE_HTTP_STATUS: Record<NormalizedErrorCode, number> = {
  AUTH_INVALID_CREDENTIALS: 401,
  AUTH_EXPIRED_TOKEN: 401,
  PERMISSION_DENIED: 403,
  CAPABILITY_NOT_SUPPORTED: 501,
  VALIDATION_ERROR: 400,
  RESOURCE_NOT_FOUND: 404,
  CONFLICT_UNAVAILABLE: 409,
  IDEMPOTENCY_CONFLICT: 409,
  RATE_LIMITED: 429,
  UPSTREAM_TIMEOUT: 504,
  UPSTREAM_UNAVAILABLE: 503,
  SCHEMA_DRIFT_ERROR: 502,
  INTERNAL_ERROR: 500,
};

export interface IntegrationErrorOptions {
  code: NormalizedErrorCode;
  message: string;
  retryable?: boolean;
  upstreamStatus?: number;
  retryAfterSeconds?: number;
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class IntegrationError extends Error {
  public readonly code: NormalizedErrorCode;
  public readonly httpStatus: number;
  public readonly retryable: boolean;
  public readonly upstreamStatus?: number;
  public readonly retryAfterSeconds?: number;
  public readonly details?: Record<string, unknown>;

  constructor(options: IntegrationErrorOptions) {
    super(options.message, { cause: options.cause });
    this.name = 'IntegrationError';
    this.code = options.code;
    this.httpStatus = ERROR_CODE_HTTP_STATUS[options.code];
    this.retryable =
      options.retryable ??
      (options.code === 'RATE_LIMITED' ||
        options.code === 'UPSTREAM_UNAVAILABLE' ||
        options.code === 'UPSTREAM_TIMEOUT' ||
        options.code === 'AUTH_EXPIRED_TOKEN');
    this.upstreamStatus = options.upstreamStatus;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.details = options.details;
  }

  public toResponseBody(correlationId: string): {
    error: {
      code: NormalizedErrorCode;
      message: string;
      retryable: boolean;
      correlationId: string;
      retryAfterSeconds?: number;
      details?: Record<string, unknown>;
    };
  } {
    return {
      error: {
        code: this.code,
        message: this.message,
        retryable: this.retryable,
        correlationId,
        ...(this.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: this.retryAfterSeconds }
          : {}),
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}

export function isIntegrationError(value: unknown): value is IntegrationError {
  return value instanceof IntegrationError;
}
