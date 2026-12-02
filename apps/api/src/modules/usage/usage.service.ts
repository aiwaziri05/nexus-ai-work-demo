import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  computeUsageCostUsdMicros,
  type UsageMetricTypeValue,
  type UsageSummaryQuery,
} from '@nexus/contracts';
import { Prisma, UsageMetricType } from '@nexus/database';
import { DatabaseService } from '../database/database.service.js';

export interface UsageMetricInput {
  metricType: UsageMetricTypeValue;
  quantity: number;
  metadata?: Record<string, unknown>;
}

export interface CallUsageBreakdown {
  callSessionId: string;
  items: Array<{
    metricType: UsageMetricTypeValue;
    quantity: number;
    unit: string;
    provider: string;
    unitCostUsdMicros: number;
    totalCostUsdMicros: number;
    recordedAt: string;
  }>;
  totalCostUsdMicros: number;
  totalCostUsd: number;
}

export interface TenantUsageSummary {
  tenantId: string;
  from: string | null;
  to: string | null;
  totalCalls: number;
  totalDurationSeconds: number;
  totalCostUsdMicros: number;
  totalCostUsd: number;
  byMetric: Record<
    string,
    {
      quantity: number;
      unit: string;
      totalCostUsdMicros: number;
      totalCostUsd: number;
      records: number;
    }
  >;
}

@Injectable()
export class UsageService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Append-only, idempotent usage metering for a call session.
   * Unique constraint `(call_session_id, metric_type)` guarantees retries or duplicate
   * disconnect events never double-bill a tenant.
   */
  public async recordCallUsage(
    tenantId: string,
    params: {
      callSessionId: string;
      sessionId?: string | null;
      metrics: UsageMetricInput[];
    },
  ): Promise<CallUsageBreakdown> {
    const validMetrics = params.metrics.filter(
      (m) => Number.isFinite(m.quantity) && m.quantity >= 0,
    );

    if (validMetrics.length > 0) {
      const rows = validMetrics.map((m) => {
        const computed = computeUsageCostUsdMicros(m.metricType, m.quantity);
        return {
          id: randomUUID(),
          tenantId,
          callSessionId: params.callSessionId,
          sessionId: params.sessionId ?? null,
          metricType: m.metricType as UsageMetricType,
          quantity: m.quantity,
          unit: computed.unit,
          unitCostUsdMicros: computed.unitCostUsdMicros,
          totalCostUsdMicros: computed.totalCostUsdMicros,
          provider: computed.provider,
          metadata: (m.metadata ?? {}) as Prisma.InputJsonValue,
        };
      });

      await this.db.runInTenantTx(tenantId, async (tx) => {
        await tx.usageRecord.createMany({
          data: rows,
          skipDuplicates: true,
        });
      });
    }

    return this.getCallUsage(tenantId, params.callSessionId);
  }

  public async getCallUsage(tenantId: string, callSessionId: string): Promise<CallUsageBreakdown> {
    const records = await this.db.runInTenantTx(tenantId, (tx) =>
      tx.usageRecord.findMany({
        where: { tenantId, callSessionId },
        orderBy: { metricType: 'asc' },
      }),
    );

    let totalCostUsdMicros = 0;
    const items = records.map((r) => {
      totalCostUsdMicros += r.totalCostUsdMicros;
      return {
        metricType: r.metricType as UsageMetricTypeValue,
        quantity: r.quantity,
        unit: r.unit,
        provider: r.provider,
        unitCostUsdMicros: r.unitCostUsdMicros,
        totalCostUsdMicros: r.totalCostUsdMicros,
        recordedAt: r.recordedAt.toISOString(),
      };
    });

    return {
      callSessionId,
      items,
      totalCostUsdMicros,
      totalCostUsd: Number((totalCostUsdMicros / 1_000_000).toFixed(6)),
    };
  }

  public async getTenantUsageSummary(
    tenantId: string,
    query: UsageSummaryQuery,
  ): Promise<TenantUsageSummary> {
    const fromDate = query.from ? new Date(query.from) : undefined;
    const toDate = query.to ? new Date(query.to) : undefined;

    const { records, calls } = await this.db.runInTenantTx(tenantId, async (tx) => {
      const recordedAtFilter =
        fromDate || toDate
          ? {
              ...(fromDate ? { gte: fromDate } : {}),
              ...(toDate ? { lte: toDate } : {}),
            }
          : undefined;

      const [usageRows, callRows] = await Promise.all([
        tx.usageRecord.findMany({
          where: {
            tenantId,
            ...(recordedAtFilter ? { recordedAt: recordedAtFilter } : {}),
          },
        }),
        tx.callSession.findMany({
          where: {
            tenantId,
            ...(recordedAtFilter ? { startedAt: recordedAtFilter } : {}),
          },
          select: { id: true, durationSeconds: true },
        }),
      ]);

      return { records: usageRows, calls: callRows };
    });

    const byMetric: TenantUsageSummary['byMetric'] = {};
    let totalCostUsdMicros = 0;

    for (const r of records) {
      totalCostUsdMicros += r.totalCostUsdMicros;
      const bucket = byMetric[r.metricType] ?? {
        quantity: 0,
        unit: r.unit,
        totalCostUsdMicros: 0,
        totalCostUsd: 0,
        records: 0,
      };
      bucket.quantity += r.quantity;
      bucket.totalCostUsdMicros += r.totalCostUsdMicros;
      bucket.totalCostUsd = Number((bucket.totalCostUsdMicros / 1_000_000).toFixed(6));
      bucket.records += 1;
      byMetric[r.metricType] = bucket;
    }

    const totalDurationSeconds = calls.reduce((acc, c) => acc + c.durationSeconds, 0);

    return {
      tenantId,
      from: fromDate?.toISOString() ?? null,
      to: toDate?.toISOString() ?? null,
      totalCalls: calls.length,
      totalDurationSeconds,
      totalCostUsdMicros,
      totalCostUsd: Number((totalCostUsdMicros / 1_000_000).toFixed(6)),
      byMetric,
    };
  }
}
