import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AuthUser, Role } from '@bfm/contracts';
import { api } from './api';

interface AuthState {
  status: 'loading' | 'signedOut' | 'signedIn';
  user: AuthUser | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthState['status']>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    const off = api.onSessionChange((s) => {
      setUser(s?.user ?? null);
      setStatus(s ? 'signedIn' : 'signedOut');
    });
    api.restore().then((ok) => {
      if (!ok) setStatus('signedOut');
    });
    return off;
  }, []);

  return (
    <AuthContext.Provider
      value={{
        status,
        user,
        login: (email, password) => api.login(email, password),
        logout: () => api.logout(),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** Mirrors the server permission matrix (BRD v1.1 §11). The server is the authority; this only hides buttons. */
export function usePermissions() {
  const role: Role | undefined = useAuth().user?.role;
  return {
    canOperate: role === 'ADMIN' || role === 'ACCOUNTANT',
    isAdmin: role === 'ADMIN',
  };
}
