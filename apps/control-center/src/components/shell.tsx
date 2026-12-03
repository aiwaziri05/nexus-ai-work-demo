'use client';

import {
  Activity,
  Bot,
  Building2,
  CreditCard,
  FileSearch,
  Gauge,
  LayoutDashboard,
  LogOut,
  PhoneCall,
  PlugZap,
  ShieldCheck,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useAdminAuth } from '@/components/providers';
import type { StaffRole } from '@/lib/api-client';

const NAV_ITEMS: ReadonlyArray<{
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  roles: readonly StaffRole[];
}> = [
  {
    href: '/',
    label: 'Overview',
    icon: LayoutDashboard,
    roles: ['SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER'],
  },
  {
    href: '/tenants',
    label: 'Tenants',
    icon: Building2,
    roles: ['SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER'],
  },
  {
    href: '/integrations',
    label: 'Integrations',
    icon: PlugZap,
    roles: ['SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER'],
  },
  {
    href: '/agents',
    label: 'AI Agents',
    icon: Bot,
    roles: ['SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER'],
  },
  {
    href: '/calls',
    label: 'Call History',
    icon: PhoneCall,
    roles: ['SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER'],
  },
  {
    href: '/usage',
    label: 'Usage & Costs',
    icon: Gauge,
    roles: ['SUPER_ADMIN', 'FDE_ENGINEER', 'FINANCE_VIEWER'],
  },
  {
    href: '/subscriptions',
    label: 'Subscriptions',
    icon: CreditCard,
    roles: ['SUPER_ADMIN', 'FINANCE_VIEWER'],
  },
  {
    href: '/health',
    label: 'Health Monitor',
    icon: Activity,
    roles: ['SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT'],
  },
  {
    href: '/logs',
    label: 'Operational Logs',
    icon: FileSearch,
    roles: ['SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER'],
  },
];

const ROLE_LABELS: Record<StaffRole, string> = {
  SUPER_ADMIN: 'Super Admin',
  FDE_ENGINEER: 'FDE Engineer',
  OPS_SUPPORT: 'Ops Support',
  FINANCE_VIEWER: 'Finance Viewer',
};

const DEV_PRESETS: ReadonlyArray<{ label: string; email: string; role: StaffRole }> = [
  { label: 'Super Admin', email: 'admin@nexus.local', role: 'SUPER_ADMIN' },
  { label: 'FDE Engineer', email: 'fde@nexus.local', role: 'FDE_ENGINEER' },
  { label: 'Ops Support', email: 'ops@nexus.local', role: 'OPS_SUPPORT' },
  { label: 'Finance Viewer', email: 'finance@nexus.local', role: 'FINANCE_VIEWER' },
];

function StaffLoginGate() {
  const { login } = useAdminAuth();
  const [email, setEmail] = useState('fde@nexus.local');
  const [password, setPassword] = useState('NexusAdmin!2026');
  const [mfaCode, setMfaCode] = useState('123456');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(email, password, mfaCode);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-6 py-12 bg-[var(--surface-canvas)]">
      <div className="w-full max-w-md border border-[var(--border-hairline)] bg-[var(--surface-elevated)] rounded-lg p-8 shadow-[0_12px_32px_rgba(24,24,27,0.06)]">
        <div className="flex items-center gap-2.5 mb-6">
          <div className="h-9 w-9 rounded-md bg-[var(--accent-primary)] text-white flex items-center justify-center">
            <ShieldCheck className="h-5 w-5" strokeWidth={1.75} />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-[var(--ink-primary)]">
              Nexus Control Center
            </h1>
            <p className="text-xs text-[var(--ink-secondary)]">
              Internal FDE &amp; Operations Staff Access
            </p>
          </div>
        </div>

        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <label htmlFor="email" className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5">
              Staff Email
            </label>
            <input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--accent-primary)]"
              placeholder="fde@nexus.local"
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5">
              Password
            </label>
            <input
              id="password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-sm text-[var(--ink-primary)]"
            />
          </div>

          <div>
            <label htmlFor="mfa" className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5">
              6-Digit MFA Verification Code
            </label>
            <input
              id="mfa"
              type="text"
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              required
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
              className="w-full rounded-md border border-[var(--border-strong)] bg-white px-3 py-2 text-sm font-mono-data tracking-widest text-[var(--ink-primary)]"
            />
          </div>

          {error && (
            <div className="rounded-md border border-[#f5c2c2] bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger)]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white text-sm font-medium py-2.5 transition-colors cursor-pointer"
          >
            {submitting ? 'Verifying credentials…' : 'Sign in with MFA'}
          </button>
        </form>

        <div className="mt-6 pt-5 border-t border-[var(--border-hairline)]">
          <p className="text-xs text-[var(--ink-tertiary)] mb-2.5">
            Local development RBAC presets (MFA code <span className="font-mono-data">123456</span>):
          </p>
          <div className="grid grid-cols-2 gap-2">
            {DEV_PRESETS.map((preset) => (
              <button
                key={preset.email}
                type="button"
                onClick={() => {
                  setEmail(preset.email);
                  setPassword('NexusAdmin!2026');
                  setMfaCode('123456');
                }}
                className="text-left rounded border border-[var(--border-hairline)] hover:border-[var(--border-strong)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs transition-colors cursor-pointer"
              >
                <span className="block font-medium text-[var(--ink-primary)]">{preset.label}</span>
                <span className="block text-[11px] font-mono-data text-[var(--ink-tertiary)] truncate">
                  {preset.email}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function ControlCenterShell({ children }: { children: ReactNode }) {
  const { session, hydrated, logout } = useAdminAuth();
  const pathname = usePathname();

  if (!hydrated) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--surface-canvas)] text-sm text-[var(--ink-secondary)]">
        Loading workspace…
      </div>
    );
  }

  if (!session) {
    return <StaffLoginGate />;
  }

  const visibleNav = NAV_ITEMS.filter((item) => item.roles.includes(session.user.role));

  return (
    <div className="min-h-screen flex bg-[var(--surface-canvas)]">
      <aside className="w-60 shrink-0 border-r border-[var(--border-hairline)] bg-[var(--surface-elevated)] flex flex-col">
        <div className="h-14 px-5 flex items-center gap-2.5 border-b border-[var(--border-hairline)]">
          <div className="h-7 w-7 rounded bg-[var(--accent-primary)] text-white flex items-center justify-center shrink-0">
            <ShieldCheck className="h-4 w-4" strokeWidth={1.75} />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold tracking-tight text-[var(--ink-primary)] truncate">
              Nexus Control
            </div>
            <div className="text-[11px] text-[var(--ink-tertiary)] truncate">
              Internal Platform Ops
            </div>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-0.5 overflow-y-auto" aria-label="Control Center">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-md text-sm transition-colors ${
                  active
                    ? 'bg-[var(--accent-tint)] text-[var(--accent-primary)] font-medium'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[var(--border-hairline)] bg-[var(--surface-canvas)]">
          <div className="px-2 py-1.5">
            <div className="text-xs font-medium text-[var(--ink-primary)] truncate">
              {session.user.name}
            </div>
            <div className="text-[11px] text-[var(--ink-tertiary)] truncate">
              {session.user.email}
            </div>
            <div className="mt-1.5 inline-flex items-center rounded border border-[var(--border-hairline)] bg-white px-2 py-0.5 text-[11px] font-medium text-[var(--accent-primary)]">
              {ROLE_LABELS[session.user.role]}
            </div>
          </div>
          <button
            type="button"
            onClick={logout}
            className="mt-2 w-full flex items-center justify-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-white hover:bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </aside>

      <main className="flex-1 min-w-0 overflow-y-auto">
        <div className="max-w-7xl mx-auto px-8 py-7">{children}</div>
      </main>
    </div>
  );
}
