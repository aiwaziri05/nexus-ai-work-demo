import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

export interface RequestContextStore {
  correlationId: string;
}

export const requestContextStorage = new AsyncLocalStorage<RequestContextStore>();

export function getCorrelationId(): string {
  return requestContextStorage.getStore()?.correlationId ?? 'unknown';
}

@Injectable()
export class CorrelationIdMiddleware implements NestMiddleware {
  public use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.header('x-correlation-id');
    const correlationId =
      incoming && incoming.trim().length > 0 && incoming.length <= 128
        ? incoming.trim()
        : randomUUID();

    res.setHeader('X-Correlation-Id', correlationId);
    requestContextStorage.run({ correlationId }, () => next());
  }
}
