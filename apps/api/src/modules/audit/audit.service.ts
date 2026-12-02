import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@nexus/database';
import { redactUnknown } from '@nexus/integration-sdk';
import { DatabaseService } from '../database/database.service.js';

export interface RecordAuditInput {
  tenantId: string;
  integrationId?: string;
  correlationId: string;
  operation: string;
  vendorKey: string;
  isSimulated: boolean;
  outcome: 'SUCCESS' | 'ERROR' | 'REPLAYED' | 'WEBHOOK_RECEIVED';
  normalizedErrorCode?: string;
  upstreamHttpStatus?: number;
  latencyMs: number;
  retryCount?: number;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  constructor(private readonly db: DatabaseService) {}

  public async record(input: RecordAuditInput): Promise<string> {
    const id = randomUUID();
    const sanitized = redactUnknown(input.metadata ?? {}) as Prisma.InputJsonValue;

    await this.db.runInTenantTx(input.tenantId, (tx) =>
      tx.integrationAuditLog.create({
        data: {
          id,
          tenantId: input.tenantId,
          integrationId: input.integrationId ?? null,
          correlationId: input.correlationId,
          operation: input.operation,
          vendorKey: input.vendorKey,
          isSimulated: input.isSimulated,
          outcome: input.outcome,
          normalizedErrorCode: input.normalizedErrorCode ?? null,
          upstreamHttpStatus: input.upstreamHttpStatus ?? null,
          latencyMs: Math.max(0, Math.round(input.latencyMs)),
          retryCount: input.retryCount ?? 0,
          sanitizedMetadata: sanitized,
        },
      }),
    );

    return id;
  }

  public async listForTenant(tenantId: string, limit = 50) {
    const safeLimit = Math.min(Math.max(1, limit), 200);
    return this.db.runInTenantTx(tenantId, async (tx) => {
      const rows = await tx.integrationAuditLog.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
        take: safeLimit,
      });

      return rows.map((row) => ({
        id: row.id,
        tenantId: row.tenantId,
        integrationId: row.integrationId,
        correlationId: row.correlationId,
        operation: row.operation,
        vendorKey: row.vendorKey,
        isSimulated: row.isSimulated,
        outcome: row.outcome,
        normalizedErrorCode: row.normalizedErrorCode,
        upstreamHttpStatus: row.upstreamHttpStatus,
        latencyMs: row.latencyMs,
        retryCount: row.retryCount,
        sanitizedMetadata: row.sanitizedMetadata,
        createdAt: row.createdAt.toISOString(),
      }));
    });
  }
}
