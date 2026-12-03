'use client';

import { useQuery } from '@tanstack/react-query';
import { EmptyState, ErrorBanner, PageHeader, StatusPill } from '@/components/ui';
import { adminFetch } from '@/lib/api-client';

interface TenantUsageRow {
  tenantId: string;
  tenantName: string;
  slug: string;
  planCode: string;
  monthlyMinuteQuota: number;
  usedMinutes: number;
  callCount: number;
  mrrUsd: number;
  cogsUsd: number;
  grossMarginPct: number | null;
  byMetric: Record<string, { quantity: number; costUsd: number }>;
}

export default function UsagePage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-usage-overview'],
    queryFn: () => adminFetch<TenantUsageRow[]>('/admin/v1/usage/overview'),
  });

  return (
    <div>
      <PageHeader
        title="Usage & Cost Tracking"
        description="Per-tenant consumption across LiveKit telephony, Murf Finch STT, Murf Falcon TTS, Google Gemini tokens, PMS API calls, and estimated gross margins."
      />

      {error ? (
        <ErrorBanner message={error instanceof Error ? error.message : 'Failed to load usage data'} />
      ) : null}

      {isLoading ? (
        <div className="text-sm text-[var(--ink-secondary)]">Loading metered usage ledger…</div>
      ) : !data || data.length === 0 ? (
        <EmptyState
          title="No usage records available"
          detail="Metered telephony, Murf, Gemini, and PMS call costs will populate automatically as calls complete."
        />
      ) : (
        <div className="border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)] overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-secondary)]">
                <th className="py-3 px-4">Tenant</th>
                <th className="py-3 px-4 text-right">Calls</th>
                <th className="py-3 px-4 text-right">Minutes / Quota</th>
                <th className="py-3 px-4 text-right">Murf TTS Chars</th>
                <th className="py-3 px-4 text-right">LLM Tokens</th>
                <th className="py-3 px-4 text-right">COGS (USD)</th>
                <th className="py-3 px-4 text-right">MRR</th>
                <th className="py-3 px-4 text-right">Gross Margin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {data.map((row) => {
                const llmTokens =
                  (row.byMetric.LLM_INPUT_TOKENS?.quantity ?? 0) +
                  (row.byMetric.LLM_OUTPUT_TOKENS?.quantity ?? 0);
                const ttsChars = row.byMetric.MURF_TTS_CHARS?.quantity ?? 0;
                const overQuota = row.usedMinutes > row.monthlyMinuteQuota;
                return (
                  <tr key={row.tenantId} className="hover:bg-[var(--surface-canvas)]/70">
                    <td className="py-3 px-4">
                      <div className="font-medium text-[var(--ink-primary)]">{row.tenantName}</div>
                      <div className="text-xs font-mono-data text-[var(--ink-tertiary)]">
                        {row.planCode}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono-data">{row.callCount}</td>
                    <td className="py-3 px-4 text-right font-mono-data">
                      <span className={overQuota ? 'text-[var(--status-danger)] font-semibold' : ''}>
                        {row.usedMinutes} / {row.monthlyMinuteQuota}m
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono-data">
                      {Math.round(ttsChars).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-data">
                      {Math.round(llmTokens).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-data">
                      ${row.cogsUsd.toFixed(4)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-data">
                      ${row.mrrUsd.toFixed(2)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      {row.grossMarginPct === null ? (
                        <StatusPill tone="neutral" label="Pilot / $0" />
                      ) : (
                        <StatusPill
                          tone={row.grossMarginPct >= 65 ? 'healthy' : 'warn'}
                          label={`${row.grossMarginPct}%`}
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
