'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { EmptyState, ErrorBanner, PageHeader, StatusPill } from '@/components/ui';
import { adminFetch } from '@/lib/api-client';

interface CallRow {
  id: string;
  tenantId: string;
  tenantName: string;
  agentName: string;
  murfVoiceId: string;
  channel: string;
  status: string;
  callerMasked: string;
  consentAnnounced: boolean;
  outcomeTag: string | null;
  transferStatus: string;
  durationSeconds: number;
  startedAt: string;
}

interface CallTimeline {
  call: {
    id: string;
    callerMasked: string;
    status: string;
    outcomeTag: string | null;
    summary: string | null;
    durationSeconds: number;
  };
  piiRedactedForRole: boolean;
  transcript: Array<{ role: string; text: string; timestamp: string }>;
  toolInvocations: Array<{
    id: string;
    toolName: string;
    operation: string;
    auditLogId: string | null;
    status: string;
    latencyMs: number;
  }>;
  usage: Array<{ metricType: string; quantity: number; unit: string; totalCostUsdMicros: number }>;
  callbackTickets: Array<{ id: string; reason: string; status: string }>;
}

export default function CallsPage() {
  const [selected, setSelected] = useState<{ tenantId: string; callId: string } | null>(null);

  const { data: calls, isLoading, error } = useQuery({
    queryKey: ['admin-calls'],
    queryFn: () => adminFetch<CallRow[]>('/admin/v1/calls?limit=100'),
  });

  const { data: timeline, isLoading: timelineLoading } = useQuery({
    queryKey: ['admin-call-timeline', selected?.callId],
    queryFn: () =>
      adminFetch<CallTimeline>(
        `/admin/v1/tenants/${selected!.tenantId}/calls/${selected!.callId}/timeline`,
      ),
    enabled: Boolean(selected),
  });

  return (
    <div>
      <PageHeader
        title="Call Monitoring & History"
        description="Inspect voice sessions, consent records, linked PMS tool invocations, audit trail references, and role-redacted transcripts."
      />

      {error ? (
        <ErrorBanner message={error instanceof Error ? error.message : 'Failed to load calls'} />
      ) : null}

      {isLoading ? (
        <div className="text-sm text-[var(--ink-secondary)]">Loading call records…</div>
      ) : !calls || calls.length === 0 ? (
        <EmptyState
          title="No calls recorded yet"
          detail="Completed WebRTC or SIP phone calls will appear here automatically with full tool timelines."
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)] overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-secondary)]">
                  <th className="py-3 px-4">Tenant &amp; Caller</th>
                  <th className="py-3 px-4">Channel</th>
                  <th className="py-3 px-4">Outcome</th>
                  <th className="py-3 px-4 text-right">Duration</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {calls.map((c) => {
                  const isSelected = selected?.callId === c.id;
                  return (
                    <tr
                      key={c.id}
                      onClick={() => setSelected({ tenantId: c.tenantId, callId: c.id })}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-[var(--accent-tint)]'
                          : 'hover:bg-[var(--surface-canvas)]'
                      }`}
                    >
                      <td className="py-3 px-4">
                        <div className="font-medium text-[var(--ink-primary)]">{c.tenantName}</div>
                        <div className="text-xs font-mono-data text-[var(--ink-tertiary)]">
                          {c.callerMasked} · {new Date(c.startedAt).toLocaleString()}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs font-mono-data text-[var(--ink-secondary)]">
                        {c.channel}
                      </td>
                      <td className="py-3 px-4">
                        <StatusPill
                          tone={
                            c.status === 'COMPLETED'
                              ? 'healthy'
                              : c.status === 'FAILED'
                                ? 'danger'
                                : 'warn'
                          }
                          label={c.outcomeTag ?? c.status}
                        />
                      </td>
                      <td className="py-3 px-4 text-right font-mono-data text-xs text-[var(--ink-primary)]">
                        {c.durationSeconds}s
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="border border-[var(--border-hairline)] rounded-lg bg-[var(--surface-elevated)] p-5">
            <h2 className="text-sm font-semibold text-[var(--ink-primary)] pb-3 border-b border-[var(--border-hairline)]">
              Call Timeline
            </h2>
            {!selected ? (
              <p className="mt-4 text-xs text-[var(--ink-secondary)]">
                Select a call from the list to inspect its transcript, tool executions, and PMS
                audit references.
              </p>
            ) : timelineLoading || !timeline ? (
              <p className="mt-4 text-xs text-[var(--ink-secondary)]">Loading timeline…</p>
            ) : (
              <div className="mt-4 space-y-5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono-data text-[var(--ink-secondary)]">
                    {timeline.call.callerMasked}
                  </span>
                  {timeline.piiRedactedForRole ? (
                    <StatusPill tone="accent" label="PII REDACTED VIEW" />
                  ) : null}
                </div>

                <div>
                  <h3 className="font-semibold text-[var(--ink-primary)] mb-2">
                    PMS Tool Invocations ({timeline.toolInvocations.length})
                  </h3>
                  {timeline.toolInvocations.length === 0 ? (
                    <p className="text-[var(--ink-tertiary)]">No external tool calls invoked.</p>
                  ) : (
                    <ul className="space-y-2">
                      {timeline.toolInvocations.map((ti) => (
                        <li
                          key={ti.id}
                          className="rounded border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-2.5"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-mono-data font-medium">{ti.operation}</span>
                            <StatusPill
                              tone={ti.status === 'SUCCESS' ? 'healthy' : 'danger'}
                              label={ti.status}
                            />
                          </div>
                          <div className="mt-1 font-mono-data text-[11px] text-[var(--ink-tertiary)]">
                            {ti.latencyMs}ms · Audit: {ti.auditLogId?.slice(0, 8) ?? 'n/a'}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <h3 className="font-semibold text-[var(--ink-primary)] mb-2">
                    Transcript ({timeline.transcript.length} turns)
                  </h3>
                  {timeline.transcript.length === 0 ? (
                    <p className="text-[var(--ink-tertiary)]">No transcript archived for this call.</p>
                  ) : (
                    <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                      {timeline.transcript.map((line, i) => (
                        <div
                          key={`${line.timestamp}-${i}`}
                          className="rounded border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-2"
                        >
                          <span className="font-semibold uppercase text-[10px] text-[var(--accent-primary)]">
                            {line.role}
                          </span>
                          <p className="mt-0.5 text-[var(--ink-primary)]">{line.text}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
