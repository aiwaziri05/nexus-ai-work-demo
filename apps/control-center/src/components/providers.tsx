'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  loadStoredSession,
  loginAdmin,
  saveStoredSession,
  type AdminSession,
  type StaffRole,
} from '@/lib/api-client';

interface AuthContextValue {
  session: AdminSession | null;
  hydrated: boolean;
  login: (email: string, password: string, mfaCode: string) => Promise<void>;
  logout: () => void;
  hasRole: (...roles: StaffRole[]) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            retry: 1,
          },
        },
      }),
  );

  const [session, setSession] = useState<AdminSession | null>(null);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setSession(loadStoredSession());
    setHydrated(true);
  }, []);

  const login = useCallback(async (email: string, password: string, mfaCode: string) => {
    const next = await loginAdmin({ email, password, mfaCode });
    saveStoredSession(next);
    setSession(next);
    queryClient.clear();
  }, [queryClient]);

  const logout = useCallback(() => {
    saveStoredSession(null);
    setSession(null);
    queryClient.clear();
  }, [queryClient]);

  const hasRole = useCallback(
    (...roles: StaffRole[]) => Boolean(session && roles.includes(session.user.role)),
    [session],
  );

  const value = useMemo(
    () => ({ session, hydrated, login, logout, hasRole }),
    [session, hydrated, login, logout, hasRole],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
    </QueryClientProvider>
  );
}

export function useAdminAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAdminAuth must be used within Providers');
  }
  return ctx;
}
