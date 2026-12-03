'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Save } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useAdminAuth } from '@/components/providers';
import { EmptyState, ErrorBanner, PageHeader, StatusPill } from '@/components/ui';
import { adminFetch } from '@/lib/api-client';

interface TenantOption {
  id: string;
  name: string;
}

interface AgentItem {
  id: string;
  name: string;
  version: number;
  llmProvider: string;
  llmModel: string;
  temperature: number;
  murfVoiceId: string;
  murfSttModel: string;
  systemPrompt: string;
  greetingText: string;
  consentDisclosure: string;
  escalationPhone: string | null;
  allowedTools: string[];
  isActive: boolean;
}

export default function AgentsPage() {
  const { hasRole } = useAdminAuth();
  const canEdit = hasRole('SUPER_ADMIN', 'FDE_ENGINEER');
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

  const { data: agents, isLoading } = useQuery({
    queryKey: ['admin-agents', selectedTenantId],
    queryFn: () => adminFetch<AgentItem[]>(`/admin/v1/tenants/${selectedTenantId}/agents`),
    enabled: Boolean(selectedTenantId),
  });

  const activeAgent = agents?.[0] ?? null;

  const [name, setName] = useState('Hotel Voice Concierge');
  const [llmModel, setLlmModel] = useState('gemini-3-flash-preview');
  const [murfVoiceId, setMurfVoiceId] = useState('Judith');
  const [escalationPhone, setEscalationPhone] = useState('+2348001234567');
  const [consentDisclosure, setConsentDisclosure] = useState(
    'Hello, you are speaking with our AI hotel concierge.',
  );
  const [greetingText, setGreetingText] = useState(
    'Welcome! How may I assist you with room availability or reservations today?',
  );
  const [systemPrompt, setSystemPrompt] = useState(
    'You are a warm, accurate hotel voice receptionist. Always verify room availability and pricing via PMS tools before quoting.',
  );
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (activeAgent) {
      setName(activeAgent.name);
      setLlmModel(activeAgent.llmModel);
      setMurfVoiceId(activeAgent.murfVoiceId);
      setEscalationPhone(activeAgent.escalationPhone ?? '');
      setConsentDisclosure(activeAgent.consentDisclosure);
      setGreetingText(activeAgent.greetingText);
      setSystemPrompt(activeAgent.systemPrompt);
    }
  }, [activeAgent]);

  const saveMutation = useMutation({
    mutationFn: () => {
      if (activeAgent) {
        return adminFetch(`/admin/v1/tenants/${selectedTenantId}/agents/${activeAgent.id}`, {
          method: 'PATCH',
          body: {
            llmModel,
            murfVoiceId,
            escalationPhone: escalationPhone || null,
            consentDisclosure,
            greetingText,
            systemPrompt,
          },
        });
      }
      return adminFetch(`/admin/v1/tenants/${selectedTenantId}/agents`, {
        method: 'POST',
        body: {
          name,
          llmProvider: 'gemini',
          llmModel,
          murfVoiceId,
          murfSttModel: 'finch_global_1.0',
          escalationPhone: escalationPhone || undefined,
          consentDisclosure,
          greetingText,
          systemPrompt,
        },
      });
    },
    onSuccess: () => {
      setErrorMsg(null);
      setFeedback('AI agent configuration published and logged to admin audit trail.');
      void qc.invalidateQueries({ queryKey: ['admin-agents', selectedTenantId] });
    },
    onError: (e) => setErrorMsg(e instanceof Error ? e.message : 'Failed to save agent config'),
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    saveMutation.mutate();
  }

  return (
    <div>
      <PageHeader
        title="AI Agent Configuration"
        description="Manage tenant-specific Murf Falcon voices, Google Gemini models, system instructions, mandatory consent disclosures, and escalation numbers."
        actions={
          <select
            aria-label="Select Tenant"
            value={selectedTenantId}
            onChange={(e) => setSelectedTenantId(e.target.value)}
            className="rounded-md border border-[var(--border-strong)] bg-white px-3 py-1.5 text-xs font-medium"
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

      {isLoading ? (
        <div className="text-sm text-[var(--ink-secondary)]">Loading agent configurations…</div>
      ) : !selectedTenantId ? (
        <EmptyState title="Select a tenant" detail="Onboard a tenant first to configure its AI voice agent." />
      ) : (
        <form
          onSubmit={onSubmit}
          className="border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)] p-6 space-y-5"
        >
          <div className="flex items-center justify-between pb-4 border-b border-[var(--border-hairline)]">
            <div>
              <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                {activeAgent ? `${activeAgent.name} (v${activeAgent.version})` : 'New Voice Agent'}
              </h2>
              <p className="text-xs text-[var(--ink-tertiary)]">
                Platform safety preamble and two-step write confirmation remain enforced server-side.
              </p>
            </div>
            <StatusPill
              tone={activeAgent?.isActive ? 'healthy' : 'neutral'}
              label={activeAgent?.isActive ? 'ACTIVE' : 'DRAFT'}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Murf Falcon 2.1 Voice ID
              </label>
              <input
                disabled={!canEdit}
                value={murfVoiceId}
                onChange={(e) => setMurfVoiceId(e.target.value)}
                className="w-full rounded-md border border-[var(--border-strong)] bg-white disabled:bg-[var(--surface-muted)] px-3 py-2 text-sm font-mono-data"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Google Gemini Model
              </label>
              <select
                disabled={!canEdit}
                value={llmModel}
                onChange={(e) => setLlmModel(e.target.value)}
                className="w-full rounded-md border border-[var(--border-strong)] bg-white disabled:bg-[var(--surface-muted)] px-3 py-2 text-sm font-mono-data"
              >
                <option value="gemini-3-flash-preview">gemini-3-flash-preview (Minimal Thinking)</option>
                <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
                <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Front-Desk Escalation Phone (E.164)
              </label>
              <input
                disabled={!canEdit}
                value={escalationPhone}
                onChange={(e) => setEscalationPhone(e.target.value)}
                placeholder="+2348001234567"
                className="w-full rounded-md border border-[var(--border-strong)] bg-white disabled:bg-[var(--surface-muted)] px-3 py-2 text-sm font-mono-data"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Mandatory AI / Recording Consent Disclosure
              </label>
              <textarea
                rows={2}
                disabled={!canEdit}
                value={consentDisclosure}
                onChange={(e) => setConsentDisclosure(e.target.value)}
                className="w-full rounded-md border border-[var(--border-strong)] bg-white disabled:bg-[var(--surface-muted)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Opening Greeting
              </label>
              <textarea
                rows={2}
                disabled={!canEdit}
                value={greetingText}
                onChange={(e) => setGreetingText(e.target.value)}
                className="w-full rounded-md border border-[var(--border-strong)] bg-white disabled:bg-[var(--surface-muted)] px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
              Business-Specific Agent Instructions
            </label>
            <textarea
              rows={5}
              disabled={!canEdit}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              className="w-full rounded-md border border-[var(--border-strong)] bg-white disabled:bg-[var(--surface-muted)] px-3 py-2 text-sm"
            />
          </div>

          {canEdit ? (
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saveMutation.isPending}
                className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white px-4 py-2 text-xs font-medium cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" />
                {saveMutation.isPending ? 'Publishing…' : 'Publish Agent Configuration'}
              </button>
            </div>
          ) : (
            <p className="text-xs text-[var(--ink-tertiary)]">
              Read-only view for your role. Contact an FDE Engineer or Super Admin to publish prompt
              changes.
            </p>
          )}
        </form>
      )}
    </div>
  );
}
