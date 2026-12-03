'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useAdminAuth } from '@/components/providers';
import { EmptyState, ErrorBanner, PageHeader, StatusPill } from '@/components/ui';
import { adminFetch } from '@/lib/api-client';

interface SubscriptionRow {
  tenantId: string;
  tenantName: string;
  slug: string;
  tenantStatus: string;
  usedMinutes: number;
  subscription: {
    id: string;
    planCode: 'PILOT' | 'STARTER' | 'GROWTH' | 'ENTERPRISE';
    status: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'CANCELLED';
    monthlyFeeUsdCents: number;
    monthlyMinuteQuota: number;
    externalBillingId: string | null;
    currentPeriodEnd: string;
  } | null;
}

const PLAN_DEFAULTS = {
  PILOT: { feeCents: 0, quota: 500 },
  STARTER: { feeCents: 29_900, quota: 1_500 },
  GROWTH: { feeCents: 79_900, quota: 5_000 },
  ENTERPRISE: { feeCents: 199_900, quota: 20_000 },
} as const;

export default function SubscriptionsPage() {
  const { hasRole } = useAdminAuth();
  const canEdit = hasRole('SUPER_ADMIN');
  const qc = useQueryClient();
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-subscriptions'],
    queryFn: () => adminFetch<SubscriptionRow[]>('/admin/v1/subscriptions'),
  });

  const updatePlanMutation = useMutation({
    mutationFn: ({
      tenantId,
      planCode,
    }: {
      tenantId: string;
      planCode: keyof typeof PLAN_DEFAULTS;
    }) => {
      const defaults = PLAN_DEFAULTS[planCode];
      return adminFetch(`/admin/v1/tenants/${tenantId}/subscription`, {
        method: 'PUT',
        body: {
          planCode,
          status: planCode === 'PILOT' ? 'TRIAL' : 'ACTIVE',
          monthlyFeeUsdCents: defaults.feeCents,
          monthlyMinuteQuota: defaults.quota,
        },
      });
    },
    onSuccess: () => {
      setErrorMsg(null);
      setFeedback('Subscription plan updated and audited.');
      void qc.invalidateQueries({ queryKey: ['admin-subscriptions'] });
      void qc.invalidateQueries({ queryKey: ['admin-overview'] });
    },
    onError: (e) => setErrorMsg(e instanceof Error ? e.message : 'Failed to update subscription'),
  });

  return (
    <div>
      <PageHeader
        title="Subscriptions & Revenue"
        description="Assign customer subscription tiers, monitor monthly voice minute allowances, and track recurring revenue."
      />

      {error ? (
        <ErrorBanner
          message={error instanceof Error ? error.message : 'Failed to load subscriptions'}
        />
      ) : null}
      {errorMsg ? <ErrorBanner message={errorMsg} /> : null}
      {feedback ? (
        <div className="mb-5 rounded-md border border-[#c6e8dc] bg-[var(--status-healthy-bg)] px-4 py-2.5 text-xs text-[var(--status-healthy)]">
          {feedback}
        </div>
      ) : null}

      {isLoading ? (
        <div className="text-sm text-[var(--ink-secondary)]">Loading subscriptions…</div>
      ) : !data || data.length === 0 ? (
        <EmptyState
          title="No tenants found"
          detail="Onboard a tenant first to manage its subscription tier and minute allowance."
        />
      ) : (
        <div className="border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)] overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-secondary)]">
                <th className="py-3 px-4">Tenant</th>
                <th className="py-3 px-4">Plan</th>
                <th className="py-3 px-4">Billing Status</th>
                <th className="py-3 px-4 text-right">Monthly Fee</th>
                <th className="py-3 px-4 text-right">Allowance Used</th>
                {canEdit ? <th className="py-3 px-4 text-right">Change Plan</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {data.map((row) => {
                const sub = row.subscription;
                const quota = sub?.monthlyMinuteQuota ?? 500;
                const pct = Math.min(100, Math.round((row.usedMinutes / quota) * 100));
                return (
                  <tr key={row.tenantId} className="hover:bg-[var(--surface-canvas)]/70">
                    <td className="py-3 px-4">
                      <div className="font-medium text-[var(--ink-primary)]">{row.tenantName}</div>
                      <div className="text-xs font-mono-data text-[var(--ink-tertiary)]">
                        {row.slug}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono-data text-xs">{sub?.planCode ?? 'PILOT'}</td>
                    <td className="py-3 px-4">
                      <StatusPill
                        tone={
                          sub?.status === 'ACTIVE'
                            ? 'healthy'
                            : sub?.status === 'PAST_DUE'
                              ? 'danger'
                              : 'warn'
                        }
                        label={sub?.status ?? 'TRIAL'}
                      />
                    </td>
                    <td className="py-3 px-4 text-right font-mono-data">
                      ${((sub?.monthlyFeeUsdCents ?? 0) / 100).toFixed(2)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-data text-xs">
                      {row.usedMinutes} / {quota}m ({pct}%)
                    </td>
                    {canEdit ? (
                      <td className="py-3 px-4 text-right">
                        <select
                          aria-label={`Plan for ${row.tenantName}`}
                          value={sub?.planCode ?? 'PILOT'}
                          onChange={(e) =>
                            updatePlanMutation.mutate({
                              tenantId: row.tenantId,
                              planCode: e.target.value as keyof typeof PLAN_DEFAULTS,
                            })
                          }
                          className="rounded border border-[var(--border-strong)] bg-white px-2 py-1 text-xs font-mono-data"
                        >
                          <option value="PILOT">PILOT ($0)</option>
                          <option value="STARTER">STARTER ($299)</option>
                          <option value="GROWTH">GROWTH ($799)</option>
                          <option value="ENTERPRISE">ENTERPRISE ($1,999)</option>
                        </select>
                      </td>
                    ) : null}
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
