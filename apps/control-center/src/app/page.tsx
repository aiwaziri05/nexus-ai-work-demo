'use client';

import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { ErrorBanner, PageHeader, StatusPill } from '@/components/ui';
import { adminFetch } from '@/lib/api-client';

interface OverviewResponse {
  tenants: { total: number; active: number };
  integrations: {
    total: number;
    readOnlyCount: number;
    realVendorCount: number;
    healthyProbes: number;
    degradedProbes: number;
  };
  calls: {
    total: number;
    resolved: number;
    escalated: number;
    resolutionRatePct: number;
    escalationRatePct: number;
    totalDurationSeconds: number;
    openCallbacks: number;
  };
  financials: {
    mrrUsd: number;
    platformCostUsd: number;
    dlqWebhooks: number;
  };
}

export default function OverviewPage() {
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => adminFetch<OverviewResponse>('/admin/v1/overview'),
  });

  return (
    <div>
      <PageHeader
        title="Platform Overview"
        description="Operational snapshot across connected customer software, active AI voice deployments, call outcomes, and platform economics."
        actions={
          <button
            type="button"
            onClick={() => void refetch()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-white hover:bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        }
      />

      {error ? (
        <ErrorBanner message={error instanceof Error ? error.message : 'Failed to load overview'} />
      ) : null}

      {isLoading || !data ? (
        <div className="text-sm text-[var(--ink-secondary)]">Loading operational telemetry…</div>
      ) : (
        <div className="space-y-8">
          <section
            aria-label="Key Operational Metrics"
            className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)] divide-y md:divide-y-0 md:divide-x divide-[var(--border-hairline)]"
          >
            <div className="p-5">
              <div className="text-xs font-medium text-[var(--ink-secondary)]">Active Tenants</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-3xl font-semibold tabular-nums text-[var(--ink-primary)]">
                  {data.tenants.active}
                </span>
                <span className="text-xs text-[var(--ink-tertiary)] tabular-nums">
                  of {data.tenants.total} onboarded
                </span>
              </div>
            </div>

            <div className="p-5">
              <div className="text-xs font-medium text-[var(--ink-secondary)]">
                Connected Integrations
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-3xl font-semibold tabular-nums text-[var(--ink-primary)]">
                  {data.integrations.total}
                </span>
                <span className="text-xs text-[var(--ink-tertiary)] tabular-nums">
                  {data.integrations.readOnlyCount} read-only · {data.integrations.realVendorCount}{' '}
                  real vendor
                </span>
              </div>
            </div>

            <div className="p-5">
              <div className="text-xs font-medium text-[var(--ink-secondary)]">
                Call Resolution Rate
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-3xl font-semibold tabular-nums text-[var(--ink-primary)]">
                  {data.calls.resolutionRatePct}%
                </span>
                <span className="text-xs text-[var(--ink-tertiary)] tabular-nums">
                  {data.calls.total} calls · {data.calls.escalationRatePct}% escalated
                </span>
              </div>
            </div>

            <div className="p-5">
              <div className="text-xs font-medium text-[var(--ink-secondary)]">
                MRR vs. Platform COGS
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-3xl font-semibold tabular-nums text-[var(--ink-primary)]">
                  ${data.financials.mrrUsd.toFixed(2)}
                </span>
                <span className="text-xs font-mono-data text-[var(--ink-tertiary)]">
                  COGS ${data.financials.platformCostUsd.toFixed(4)}
                </span>
              </div>
            </div>
          </section>

          <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)]">
              <div className="px-5 py-3.5 border-b border-[var(--border-hairline)] flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
                  Integration Health &amp; Queues
                </h2>
                <Link
                  href="/health"
                  className="text-xs font-medium text-[var(--accent-primary)] hover:underline"
                >
                  Open health monitor
                </Link>
              </div>
              <dl className="divide-y divide-[var(--border-hairline)] text-sm">
                <div className="px-5 py-3 flex items-center justify-between">
                  <dt className="text-[var(--ink-secondary)]">Healthy Vendor Probes</dt>
                  <dd className="font-mono-data font-medium text-[var(--status-healthy)]">
                    {data.integrations.healthyProbes}
                  </dd>
                </div>
                <div className="px-5 py-3 flex items-center justify-between">
                  <dt className="text-[var(--ink-secondary)]">Degraded / Failing Probes</dt>
                  <dd>
                    <StatusPill
                      tone={data.integrations.degradedProbes > 0 ? 'danger' : 'healthy'}
                      label={`${data.integrations.degradedProbes} degraded`}
                    />
                  </dd>
                </div>
                <div className="px-5 py-3 flex items-center justify-between">
                  <dt className="text-[var(--ink-secondary)]">Failed Webhook DLQ Backlog</dt>
                  <dd>
                    <StatusPill
                      tone={data.financials.dlqWebhooks > 0 ? 'warn' : 'healthy'}
                      label={`${data.financials.dlqWebhooks} in DLQ`}
                    />
                  </dd>
                </div>
                <div className="px-5 py-3 flex items-center justify-between">
                  <dt className="text-[var(--ink-secondary)]">Open Human Callback Tickets</dt>
                  <dd className="font-mono-data font-medium text-[var(--ink-primary)]">
                    {data.calls.openCallbacks}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)]">
              <div className="px-5 py-3.5 border-b border-[var(--border-hairline)] flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
                  FDE Onboarding Checklist
                </h2>
                <Link
                  href="/tenants"
                  className="text-xs font-medium text-[var(--accent-primary)] hover:underline"
                >
                  Manage tenants
                </Link>
              </div>
              <ol className="divide-y divide-[var(--border-hairline)] text-sm">
                <li className="px-5 py-3 flex items-center justify-between gap-4">
                  <span className="text-[var(--ink-primary)]">
                    Register customer tenant, timezone &amp; retention policy
                  </span>
                  <Link href="/tenants" className="text-xs text-[var(--accent-primary)] shrink-0">
                    Tenants
                  </Link>
                </li>
                <li className="px-5 py-3 flex items-center justify-between gap-4">
                  <span className="text-[var(--ink-primary)]">
                    Attach vendor adapter (Mews), vault write-only credentials &amp; test connection
                  </span>
                  <Link
                    href="/integrations"
                    className="text-xs text-[var(--accent-primary)] shrink-0"
                  >
                    Integrations
                  </Link>
                </li>
                <li className="px-5 py-3 flex items-center justify-between gap-4">
                  <span className="text-[var(--ink-primary)]">
                    Configure Murf voice, Gemini prompt &amp; approved tool allowlist
                  </span>
                  <Link href="/agents" className="text-xs text-[var(--accent-primary)] shrink-0">
                    AI Agents
                  </Link>
                </li>
                <li className="px-5 py-3 flex items-center justify-between gap-4">
                  <span className="text-[var(--ink-primary)]">
                    Verify live call timelines, PMS audit IDs &amp; metered unit costs
                  </span>
                  <Link href="/calls" className="text-xs text-[var(--accent-primary)] shrink-0">
                    Call History
                  </Link>
                </li>
              </ol>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
