'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useAdminAuth } from '@/components/providers';
import { EmptyState, ErrorBanner, PageHeader, StatusPill } from '@/components/ui';
import { adminFetch } from '@/lib/api-client';

interface TenantItem {
  id: string;
  slug: string;
  name: string;
  industry: string;
  timezone: string;
  status: string;
  counts: {
    integrations: number;
    agentConfigs: number;
    callSessions: number;
    sipRoutes: number;
  };
  subscription: {
    planCode: string;
    status: string;
    monthlyFeeUsdCents: number;
    monthlyMinuteQuota: number;
  } | null;
  createdAt: string;
}

export default function TenantsPage() {
  const { hasRole } = useAdminAuth();
  const canEdit = hasRole('SUPER_ADMIN', 'FDE_ENGINEER');
  const qc = useQueryClient();

  const [showForm, setShowForm] = useState(false);
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('HOTEL');
  const [timezone, setTimezone] = useState('Africa/Lagos');
  const [transcriptTtlDays, setTranscriptTtlDays] = useState(30);
  const [feedback, setFeedback] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-tenants'],
    queryFn: () => adminFetch<TenantItem[]>('/admin/v1/tenants'),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      adminFetch('/admin/v1/tenants', {
        method: 'POST',
        body: {
          slug,
          name,
          industry,
          timezone,
          retentionPolicy: { transcriptTtlDays, auditRetentionDays: 365 },
        },
      }),
    onSuccess: () => {
      setShowForm(false);
      setSlug('');
      setName('');
      setFeedback('Tenant onboarded and recorded in admin audit log.');
      void qc.invalidateQueries({ queryKey: ['admin-tenants'] });
      void qc.invalidateQueries({ queryKey: ['admin-overview'] });
    },
  });

  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      adminFetch(`/admin/v1/tenants/${id}`, {
        method: 'PATCH',
        body: { status },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-tenants'] });
      void qc.invalidateQueries({ queryKey: ['admin-overview'] });
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    createMutation.mutate();
  }

  return (
    <div>
      <PageHeader
        title="Client & Tenant Management"
        description="Onboard business customers, configure regional timezones and transcript retention policies, and control tenant activation state."
        actions={
          canEdit ? (
            <button
              type="button"
              onClick={() => setShowForm((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white px-3.5 py-2 text-xs font-medium cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Onboard Tenant
            </button>
          ) : null
        }
      />

      {error ? (
        <ErrorBanner message={error instanceof Error ? error.message : 'Failed to load tenants'} />
      ) : null}
      {createMutation.error ? (
        <ErrorBanner
          message={
            createMutation.error instanceof Error
              ? createMutation.error.message
              : 'Failed to create tenant'
          }
        />
      ) : null}
      {feedback ? (
        <div className="mb-5 rounded-md border border-[#c6e8dc] bg-[var(--status-healthy-bg)] px-4 py-2.5 text-xs text-[var(--status-healthy)]">
          {feedback}
        </div>
      ) : null}

      {showForm && canEdit ? (
        <form
          onSubmit={onSubmit}
          className="mb-6 border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)] p-5"
        >
          <h2 className="text-sm font-semibold text-[var(--ink-primary)] mb-4">
            Register New Customer Tenant
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Business Name
              </label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Eko Boutique Hotel"
                className="w-full rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Slug (lowercase)
              </label>
              <input
                required
                pattern="[a-z0-9-]+"
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase())}
                placeholder="eko-boutique-hotel"
                className="w-full rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-sm font-mono-data"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Industry Vertical
              </label>
              <select
                value={industry}
                onChange={(e) => setIndustry(e.target.value)}
                className="w-full rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-sm"
              >
                <option value="HOTEL">Hotel (PMS)</option>
                <option value="CLINIC">Clinic / Hospital</option>
                <option value="LOGISTICS">Logistics &amp; Dispatch</option>
                <option value="REAL_ESTATE">Real Estate CRM</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                IANA Timezone
              </label>
              <input
                required
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-sm font-mono-data"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Transcript Retention (Days)
              </label>
              <input
                type="number"
                min={1}
                max={365}
                value={transcriptTtlDays}
                onChange={(e) => setTranscriptTtlDays(Number(e.target.value))}
                className="w-full rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-sm tabular-nums"
              />
            </div>
          </div>
          <div className="mt-4 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-md border border-[var(--border-strong)] bg-white px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white px-4 py-1.5 text-xs font-medium cursor-pointer"
            >
              {createMutation.isPending ? 'Creating…' : 'Create Tenant'}
            </button>
          </div>
        </form>
      ) : null}

      {isLoading ? (
        <div className="text-sm text-[var(--ink-secondary)]">Loading tenants…</div>
      ) : !data || data.length === 0 ? (
        <EmptyState
          title="No customer tenants onboarded yet"
          detail="Use Onboard Tenant above to register your first pilot hotel or business."
        />
      ) : (
        <div className="border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)] overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-secondary)]">
                <th className="py-3 px-4">Tenant</th>
                <th className="py-3 px-4">Industry</th>
                <th className="py-3 px-4">Timezone</th>
                <th className="py-3 px-4">Connected</th>
                <th className="py-3 px-4">Status</th>
                {canEdit ? <th className="py-3 px-4 text-right">Action</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {data.map((tenant) => (
                <tr key={tenant.id} className="hover:bg-[var(--surface-canvas)]/70">
                  <td className="py-3 px-4">
                    <div className="font-medium text-[var(--ink-primary)]">{tenant.name}</div>
                    <div className="text-xs font-mono-data text-[var(--ink-tertiary)]">
                      {tenant.slug} · {tenant.id.slice(0, 8)}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs text-[var(--ink-secondary)]">
                    {tenant.industry}
                  </td>
                  <td className="py-3 px-4 text-xs font-mono-data text-[var(--ink-secondary)]">
                    {tenant.timezone}
                  </td>
                  <td className="py-3 px-4 text-xs text-[var(--ink-secondary)] tabular-nums">
                    {tenant.counts.integrations} integrations · {tenant.counts.agentConfigs} agents ·{' '}
                    {tenant.counts.callSessions} calls
                  </td>
                  <td className="py-3 px-4">
                    <StatusPill
                      tone={
                        tenant.status === 'ACTIVE'
                          ? 'healthy'
                          : tenant.status === 'SUSPENDED'
                            ? 'danger'
                            : 'warn'
                      }
                      label={tenant.status}
                    />
                  </td>
                  {canEdit ? (
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() =>
                          toggleStatusMutation.mutate({
                            id: tenant.id,
                            status: tenant.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE',
                          })
                        }
                        className="rounded border border-[var(--border-strong)] bg-white hover:bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-medium text-[var(--ink-primary)] cursor-pointer"
                      >
                        {tenant.status === 'ACTIVE' ? 'Pause' : 'Activate'}
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
