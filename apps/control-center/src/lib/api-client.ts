export type StaffRole = 'SUPER_ADMIN' | 'FDE_ENGINEER' | 'OPS_SUPPORT' | 'FINANCE_VIEWER';

export interface StaffUser {
  id: string | null;
  email: string;
  name: string;
  role: StaffRole;
  mfaEnabled: boolean;
}

export interface AdminSession {
  accessToken: string;
  expiresAt: string;
  user: StaffUser;
}

const API_BASE =
  process.env.NEXT_PUBLIC_CORE_API_URL?.replace(/\/+$/, '') || 'http://127.0.0.1:3000';
const SESSION_KEY = 'nexus_control_center_session_v1';

export function loadStoredSession(): AdminSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AdminSession;
    if (!parsed.accessToken || new Date(parsed.expiresAt).getTime() <= Date.now()) {
      window.sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveStoredSession(session: AdminSession | null): void {
  if (typeof window === 'undefined') return;
  if (!session) {
    window.sessionStorage.removeItem(SESSION_KEY);
  } else {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }
}

export class AdminApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function adminFetch<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: unknown;
    token?: string | null;
  } = {},
): Promise<T> {
  const token = options.token ?? loadStoredSession()?.accessToken ?? null;
  const res = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });

  const text = await res.text();
  let json: unknown = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { message: text };
  }

  if (!res.ok) {
    const errObj = json as { message?: string; error?: { message?: string } };
    const msg = errObj?.error?.message || errObj?.message || `Request failed (${res.status})`;
    throw new AdminApiError(res.status, msg);
  }

  return json as T;
}

export async function loginAdmin(payload: {
  email: string;
  password: string;
  mfaCode: string;
}): Promise<AdminSession> {
  return adminFetch<AdminSession>('/admin/v1/auth/login', {
    method: 'POST',
    body: payload,
    token: null,
  });
}
