'use client';

import type { ReactNode } from 'react';

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 pb-5 mb-6 border-b border-[var(--border-hairline)]">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">{title}</h1>
        <p className="mt-1 text-sm text-[var(--ink-secondary)] max-w-2xl">{description}</p>
      </div>
      {actions ? <div className="flex items-center gap-2.5">{actions}</div> : null}
    </header>
  );
}

export function StatusPill({
  tone,
  label,
}: {
  tone: 'healthy' | 'warn' | 'danger' | 'neutral' | 'accent';
  label: string;
}) {
  const styles: Record<typeof tone, string> = {
    healthy: 'bg-[var(--status-healthy-bg)] text-[var(--status-healthy)] border-[#c6e8dc]',
    warn: 'bg-[var(--status-warn-bg)] text-[var(--status-warn)] border-[#f3deb0]',
    danger: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)] border-[#f5c7c7]',
    accent: 'bg-[var(--accent-tint)] text-[var(--accent-primary)] border-[#c7dfe4]',
    neutral: 'bg-[var(--surface-muted)] text-[var(--ink-secondary)] border-[var(--border-hairline)]',
  };

  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${styles[tone]}`}
    >
      {label}
    </span>
  );
}

export function ErrorBanner({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="rounded-md border border-[#f5c2c2] bg-[var(--status-danger-bg)] px-4 py-3 text-sm text-[var(--status-danger)] mb-5"
    >
      {message}
    </div>
  );
}

export function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--surface-elevated)] px-6 py-10 text-center">
      <p className="text-sm font-medium text-[var(--ink-primary)]">{title}</p>
      <p className="mt-1 text-xs text-[var(--ink-secondary)]">{detail}</p>
    </div>
  );
}
