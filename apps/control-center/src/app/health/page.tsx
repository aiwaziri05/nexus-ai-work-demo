'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { EmptyState, ErrorBanner, PageHeader, StatusPill } from '@/components/ui';
import { adminFetch } from '@/lib/api-client';

interface HealthItem {
  integrationId: string;
  tenantId: string;
  tenantName: string;
  domain: string;
  vendorKey: string;
  isSimulated: boolean;
  status: string;
  readOnlyMode: boolean;
  healthy: boolean | null;
  lastCheckedAt: string | null;
  lastErrorCode: string | null;
  errorRatePct: number;
  avgLatencyMs: number;
  queuedWebhooks: number;
  dlqWebhooks: number;
}

export default function HealthMonitorPage() {
  const qc = useQueryClient();
  const [probeMessage, setProbeMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-health-integrations'],
    queryFn: () => adminFetch<HealthItem[]>('/admin/v1/health/integrations'),
  });

  const probeMutation = useMutation({
    mutationFn: ({ tenantId, integrationId }: { tenantId: string; integrationId: string }) =>
      adminFetch<{ health: { healthy: boolean; latencyMs: number } }>(
        `/admin/v1/tenants/${tenantId}/integrations/${integrationId}/test-connection`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      setErrorMsg(null);
      setProbeMessage(
        res.health.healthy
          ? `Manual health probe succeeded (${res.health.latencyMs}ms).`
          : 'Manual health probe reported degraded upstream status.',
      );
      void qc.invalidateQueries({ queryKey: ['admin-health-integrations'] });
    },
    onError: (e) => setErrorMsg(e instanceof Error ? e.message : 'Health probe failed'),
  });

  return (
    <div>
      <PageHeader
        title="Integration Health Monitoring"
        description="Live vendor probe status, rolling error rates, average API latency, webhook backlog depth, and on-demand connection checks."
      />

      {error ? (
        <ErrorBanner message={error instanceof Error ? error.message : 'Failed to load health'} />
      ) : null}
      {errorMsg ? <ErrorBanner message={errorMsg} /> : null}
      {probeMessage ? (
        <div className="mb-5 rounded-md border border-[#c6e8dc] bg-[var(--status-healthy-bg)] px-4 py-2.5 text-xs text-[var(--status-healthy)]">
          {probeMessage}
        </div>
      ) : null}

      {isLoading ? (
        <div className="text-sm text-[var(--ink-secondary)]">Loading health probes…</div>
      ) : !data || data.length === 0 ? (
        <EmptyState
          title="No integrations configured"
          detail="Attach an external vendor adapter to begin health monitoring."
        />
      ) : (
        <div className="border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)] overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-secondary)]">
                <th className="py-3 px-4">Tenant &amp; Vendor</th>
                <th className="py-3 px-4">Probe Status</th>
                <th className="py-3 px-4 text-right">Error Rate</th>
                <th className="py-3 px-4 text-right">Avg Latency</th>
                <th className="py-3 px-4 text-right">Webhook DLQ</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {data.map((item) => (
                <tr key={item.integrationId} className="hover:bg-[var(--surface-canvas)]/70">
                  <td className="py-3 px-4">
                    <div className="font-medium text-[var(--ink-primary)]">{item.tenantName}</div>
                    <div className="text-xs font-mono-data text-[var(--ink-tertiary)]">
                      {item.vendorKey} ({item.domain}) {item.isSimulated ? '· SIMULATED' : '· REAL'}
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <StatusPill
                      tone={
                        item.healthy === true
                          ? 'healthy'
                          : item.healthy === false
                            ? 'danger'
                            : 'neutral'
                      }
                      label={
                        item.healthy === true
                          ? 'HEALTHY'
                          : item.healthy === false
                            ? `DEGRADED (${item.lastErrorCode ?? 'ERR'})`
                            : 'NOT PROBED'
                      }
                    />
                  </td>
                  <td className="py-3 px-4 text-right font-mono-data">{item.errorRatePct}%</td>
                  <td className="py-3 px-4 text-right font-mono-data">{item.avgLatencyMs}ms</td>
                  <td className="py-3 px-4 text-right font-mono-data">
                    {item.dlqWebhooks > 0 ? (
                      <StatusPill tone="danger" label={`${item.dlqWebhooks} DLQ`} />
                    ) : (
                      '0'
                    )}
                  </td>
                  <td className="py-3 px-4 text-right">
                    <button
                      type="button"
                      onClick={() =>
                        probeMutation.mutate({
                          tenantId: item.tenantId,
                          integrationId: item.integrationId,
                        })
                      }
                      disabled={probeMutation.isPending}
                      className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] bg-white hover:bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-medium cursor-pointer"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Re-probe
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
