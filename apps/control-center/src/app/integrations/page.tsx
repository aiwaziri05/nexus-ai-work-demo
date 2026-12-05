'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, KeyRound, PlugZap, ShieldAlert } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useAdminAuth } from '@/components/providers';
import { EmptyState, ErrorBanner, PageHeader, StatusPill } from '@/components/ui';
import { adminFetch } from '@/lib/api-client';

interface TenantOption {
  id: string;
  name: string;
  slug: string;
}

interface IntegrationItem {
  id: string;
  tenantId: string;
  domain: string;
  vendorKey: string;
  isSimulated: boolean;
  status: string;
  readOnlyMode: boolean;
  enabledCapabilities: string[];
  effectiveAllowedOperations: string[];
  adapterCapabilities: Record<string, { supported: boolean; mode: 'read' | 'write'; reason?: string }>;
  activeCredential: {
    id: string;
    authType: string;
    keyVersion: number;
    maskedHint: string;
    rotatedAt: string;
  } | null;
  latestHealth: {
    healthy: boolean;
    latencyMs: number;
    errorCode: string | null;
    checkedAt: string;
  } | null;
}

export default function IntegrationsPage() {
  const { hasRole } = useAdminAuth();
  const canEdit = hasRole('SUPER_ADMIN', 'FDE_ENGINEER');
  const canTest = hasRole('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT');
  const qc = useQueryClient();

  const { data: tenants } = useQuery({
    queryKey: ['admin-tenants'],
    queryFn: () => adminFetch<TenantOption[]>('/admin/v1/tenants'),
  });

  const [selectedTenantId, setSelectedTenantId] = useState('');
  useEffect(() => {
    if (!selectedTenantId && tenants && tenants.length > 0) {
      setSelectedTenantId(tenants[0]!.id);
    }
  }, [tenants, selectedTenantId]);

  const { data: integrations, isLoading } = useQuery({
    queryKey: ['admin-integrations', selectedTenantId],
    queryFn: () =>
      adminFetch<IntegrationItem[]>(`/admin/v1/tenants/${selectedTenantId}/integrations`),
    enabled: Boolean(selectedTenantId),
  });

  // Attach new vendor adapter state
  const [vendorKey, setVendorKey] = useState('mews');
  const [baseUrl, setBaseUrl] = useState('https://api.mews-demo.com');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Write-only credential vault state
  const [credTargetId, setCredTargetId] = useState<string | null>(null);
  const [clientToken, setClientToken] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [apiKey, setApiKey] = useState('');

  const createIntMutation = useMutation({
    mutationFn: () =>
      adminFetch(`/admin/v1/tenants/${selectedTenantId}/integrations`, {
        method: 'POST',
        body: {
          domain: vendorKey === 'mock-clinic' ? 'clinic' : 'hotel',
          vendorKey,
          readOnlyMode: true,
          vendorConfig: { baseUrl },
        },
      }),
    onSuccess: () => {
      setErrorMsg(null);
      setFeedback(`Attached ${vendorKey} integration in safe Read-Only mode.`);
      void qc.invalidateQueries({ queryKey: ['admin-integrations', selectedTenantId] });
    },
    onError: (e) => setErrorMsg(e instanceof Error ? e.message : 'Failed to attach integration'),
  });

  const vaultCredMutation = useMutation({
    mutationFn: ({ integrationId, isMews }: { integrationId: string; isMews: boolean }) =>
      adminFetch(`/admin/v1/tenants/${selectedTenantId}/integrations/${integrationId}/credentials`, {
        method: 'POST',
        body: isMews
          ? {
              authType: 'CLIENT_ACCESS_TOKENS',
              payload: { clientToken, accessToken },
            }
          : {
              authType: 'API_KEY',
              payload: { apiKey },
            },
      }),
    onSuccess: () => {
      setClientToken('');
      setAccessToken('');
      setApiKey('');
      setCredTargetId(null);
      setErrorMsg(null);
      setFeedback('Credentials envelope-encrypted with AES-256-GCM and vaulted write-only.');
      void qc.invalidateQueries({ queryKey: ['admin-integrations', selectedTenantId] });
    },
    onError: (e) => setErrorMsg(e instanceof Error ? e.message : 'Failed to store credentials'),
  });

  const testConnMutation = useMutation({
    mutationFn: (integrationId: string) =>
      adminFetch<{ health: { healthy: boolean; latencyMs: number; errorCode?: string } }>(
        `/admin/v1/tenants/${selectedTenantId}/integrations/${integrationId}/test-connection`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      setErrorMsg(null);
      setFeedback(
        res.health.healthy
          ? `Live connection verified (${res.health.latencyMs}ms).`
          : `Connection probe failed: ${res.health.errorCode ?? 'UPSTREAM_ERROR'}.`,
      );
      void qc.invalidateQueries({ queryKey: ['admin-integrations', selectedTenantId] });
    },
    onError: (e) => setErrorMsg(e instanceof Error ? e.message : 'Connection test failed'),
  });

  const toggleReadOnlyMutation = useMutation({
    mutationFn: ({
      integrationId,
      readOnlyMode,
      enabledCapabilities,
    }: {
      integrationId: string;
      readOnlyMode: boolean;
      enabledCapabilities: string[];
    }) =>
      adminFetch(`/admin/v1/tenants/${selectedTenantId}/integrations/${integrationId}`, {
        method: 'PATCH',
        body: { readOnlyMode, enabledCapabilities },
      }),
    onSuccess: () => {
      setErrorMsg(null);
      setFeedback('Integration permissions updated and logged to admin audit trail.');
      void qc.invalidateQueries({ queryKey: ['admin-integrations', selectedTenantId] });
    },
    onError: (e) => setErrorMsg(e instanceof Error ? e.message : 'Failed to update permissions'),
  });

  function onAttachSubmit(e: FormEvent) {
    e.preventDefault();
    createIntMutation.mutate();
  }

  return (
    <div>
      <PageHeader
        title="External Integration Management"
        description="Connect customer PMS/CRM software through vendor adapters, rotate write-only KMS credentials, test live connectivity, and govern read-only vs. approved write permissions."
        actions={
          <select
            aria-label="Select Tenant"
            value={selectedTenantId}
            onChange={(e) => setSelectedTenantId(e.target.value)}
            className="rounded-md border border-[var(--border-strong)] bg-white px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)]"
          >
            {(tenants ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        }
      />

      {errorMsg ? <ErrorBanner message={errorMsg} /> : null}
      {feedback ? (
        <div className="mb-5 rounded-md border border-[#c6e8dc] bg-[var(--status-healthy-bg)] px-4 py-2.5 text-xs text-[var(--status-healthy)]">
          {feedback}
        </div>
      ) : null}

      {canEdit && selectedTenantId ? (
        <form
          onSubmit={onAttachSubmit}
          className="mb-6 border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)] p-5"
        >
          <h2 className="text-sm font-semibold text-[var(--ink-primary)] mb-3">
            Attach Vendor Adapter
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Vendor Adapter
              </label>
              <select
                value={vendorKey}
                onChange={(e) => {
                  const val = e.target.value;
                  setVendorKey(val);
                  setBaseUrl(
                    val === 'mews'
                      ? 'https://api.mews-demo.com'
                      : val === 'mock-clinic'
                        ? 'http://127.0.0.1:4020'
                        : 'http://127.0.0.1:4010',
                  );
                }}
                className="w-full rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-sm"
              >
                <option value="mews">Mews Connector API (Real Hotel PMS)</option>
                <option value="mock-hotel">Simulated Hotel PMS (Demo / Dev)</option>
                <option value="mock-clinic">Simulated Dental Clinic EMR (Demo / Dev)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Vendor API Base URL
              </label>
              <input
                required
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                className="w-full rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-sm font-mono-data"
              />
            </div>
            <div>
              <button
                type="submit"
                disabled={createIntMutation.isPending}
                className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white px-4 py-2 text-xs font-medium cursor-pointer"
              >
                <PlugZap className="h-3.5 w-3.5" />
                Attach in Read-Only Mode
              </button>
            </div>
          </div>
        </form>
      ) : null}

      {isLoading ? (
        <div className="text-sm text-[var(--ink-secondary)]">Loading integrations…</div>
      ) : !integrations || integrations.length === 0 ? (
        <EmptyState
          title="No external integrations attached for this tenant"
          detail="Attach Mews Connector API or another supported vendor adapter above."
        />
      ) : (
        <div className="space-y-4">
          {integrations.map((intItem) => {
            const isMews = intItem.vendorKey === 'mews';
            return (
              <div
                key={intItem.id}
                className="border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)] p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[var(--border-hairline)]">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                        {intItem.vendorKey.toUpperCase()} ({intItem.domain})
                      </h3>
                      <StatusPill
                        tone={intItem.isSimulated ? 'warn' : 'accent'}
                        label={intItem.isSimulated ? 'SIMULATED' : 'REAL VENDOR'}
                      />
                      <StatusPill
                        tone={intItem.readOnlyMode ? 'neutral' : 'warn'}
                        label={intItem.readOnlyMode ? 'READ-ONLY' : 'WRITES APPROVED'}
                      />
                      {intItem.latestHealth ? (
                        <StatusPill
                          tone={intItem.latestHealth.healthy ? 'healthy' : 'danger'}
                          label={
                            intItem.latestHealth.healthy
                              ? `HEALTHY (${intItem.latestHealth.latencyMs}ms)`
                              : `UNHEALTHY (${intItem.latestHealth.errorCode ?? 'ERR'})`
                          }
                        />
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs font-mono-data text-[var(--ink-tertiary)]">
                      Integration ID: {intItem.id} · Active Credential:{' '}
                      {intItem.activeCredential
                        ? `v${intItem.activeCredential.keyVersion} (${intItem.activeCredential.maskedHint})`
                        : 'Not vaulted'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {canTest ? (
                      <button
                        type="button"
                        onClick={() => testConnMutation.mutate(intItem.id)}
                        disabled={testConnMutation.isPending}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-white hover:bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium cursor-pointer"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-healthy)]" />
                        Test Connection
                      </button>
                    ) : null}
                    {canEdit ? (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            setCredTargetId(credTargetId === intItem.id ? null : intItem.id)
                          }
                          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-white hover:bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium cursor-pointer"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          Rotate Credentials
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            toggleReadOnlyMutation.mutate({
                              integrationId: intItem.id,
                              readOnlyMode: !intItem.readOnlyMode,
                              enabledCapabilities: !intItem.readOnlyMode
                                ? intItem.enabledCapabilities
                                : Object.entries(intItem.adapterCapabilities)
                                    .filter(([, c]) => c.supported)
                                    .map(([k]) => k),
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-white hover:bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium cursor-pointer"
                        >
                          <ShieldAlert className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                          {intItem.readOnlyMode ? 'Approve Writes' : 'Lock Read-Only'}
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>

                {credTargetId === intItem.id && canEdit ? (
                  <div className="my-4 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-4">
                    <p className="text-xs font-medium text-[var(--ink-primary)] mb-3">
                      Write-Only Credential Vault (secrets are AES-256-GCM encrypted and never
                      displayed again)
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {isMews ? (
                        <>
                          <input
                            type="password"
                            placeholder="Mews ClientToken"
                            value={clientToken}
                            onChange={(e) => setClientToken(e.target.value)}
                            className="rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-xs font-mono-data"
                          />
                          <input
                            type="password"
                            placeholder="Mews AccessToken"
                            value={accessToken}
                            onChange={(e) => setAccessToken(e.target.value)}
                            className="rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-xs font-mono-data"
                          />
                        </>
                      ) : (
                        <input
                          type="password"
                          placeholder="Vendor API Key"
                          value={apiKey}
                          onChange={(e) => setApiKey(e.target.value)}
                          className="rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-xs font-mono-data"
                        />
                      )}
                    </div>
                    <div className="mt-3 flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setCredTargetId(null)}
                        className="rounded border border-[var(--border-strong)] bg-white px-3 py-1 text-xs cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          vaultCredMutation.mutate({ integrationId: intItem.id, isMews })
                        }
                        disabled={vaultCredMutation.isPending}
                        className="rounded bg-[var(--accent-primary)] text-white px-3 py-1 text-xs font-medium cursor-pointer"
                      >
                        Encrypt &amp; Vault
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="mt-4">
                  <div className="text-xs font-medium text-[var(--ink-secondary)] mb-2">
                    Discovered Capabilities &amp; Runtime Gate
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(intItem.adapterCapabilities).map(([op, cap]) => {
                      const effective = intItem.effectiveAllowedOperations.includes(op);
                      return (
                        <span
                          key={op}
                          className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-mono-data ${
                            effective
                              ? 'border-[#c6e8dc] bg-[var(--status-healthy-bg)] text-[var(--status-healthy)]'
                              : 'border-[var(--border-hairline)] bg-[var(--surface-muted)] text-[var(--ink-tertiary)]'
                          }`}
                        >
                          {op}
                          <span className="text-[10px] uppercase">
                            {!cap.supported ? 'unsupported' : cap.mode}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
