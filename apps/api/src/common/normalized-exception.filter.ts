import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { isIntegrationError } from '@nexus/contracts';
import { redactString, redactUnknown } from '@nexus/integration-sdk';
import type { Response } from 'express';
import { getCorrelationId } from './correlation-id.js';

@Catch()
export class NormalizedExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(NormalizedExceptionFilter.name);

  public catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const correlationId = getCorrelationId();

    if (isIntegrationError(exception)) {
      const safeBody = redactUnknown(exception.toResponseBody(correlationId));
      res.status(exception.httpStatus).json(safeBody);
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const rawResponse = exception.getResponse();
      const message =
        typeof rawResponse === 'string'
          ? rawResponse
          : typeof rawResponse === 'object' &&
              rawResponse !== null &&
              'message' in rawResponse &&
              typeof (rawResponse as { message: unknown }).message === 'string'
            ? (rawResponse as { message: string }).message
            : exception.message;

      const code =
        status === HttpStatus.UNAUTHORIZED
          ? 'AUTH_INVALID_CREDENTIALS'
          : status === HttpStatus.FORBIDDEN
            ? 'PERMISSION_DENIED'
            : status === HttpStatus.NOT_FOUND
              ? 'RESOURCE_NOT_FOUND'
              : status === HttpStatus.CONFLICT
                ? 'CONFLICT_UNAVAILABLE'
                : status === HttpStatus.TOO_MANY_REQUESTS
                  ? 'RATE_LIMITED'
                  : status === HttpStatus.BAD_REQUEST
                    ? 'VALIDATION_ERROR'
                    : 'INTERNAL_ERROR';

      const details =
        typeof rawResponse === 'object' && rawResponse !== null && 'errors' in rawResponse
          ? { issues: redactUnknown((rawResponse as { errors: unknown }).errors) }
          : undefined;

      res.status(status).json({
        error: {
          code,
          message: redactString(message),
          retryable: status === HttpStatus.TOO_MANY_REQUESTS || status >= 500,
          correlationId,
          ...(details ? { details } : {}),
        },
      });
      return;
    }

    const safeErrMessage =
      exception instanceof Error ? redactString(exception.message) : 'Unexpected server error';
    this.logger.error(`Unhandled exception [${correlationId}]: ${safeErrMessage}`);

    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred',
        retryable: false,
        correlationId,
      },
    });
  }
}
