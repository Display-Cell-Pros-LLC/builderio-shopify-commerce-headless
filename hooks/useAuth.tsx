'use client';

import type { ReactNode } from 'react';
import { useCallback, useMemo } from 'react';
import { useUserRole } from './useUserRole';

// SHA-256 hashes of the two authorized owner emails so addresses are not exposed in client JS.
const OWNER_EMAIL_SHA256_ALLOWLIST = new Set([
  '91ef4fe7f9915011a9da6a85eaa36ecab08acd349363d0f6c5198b855a5c6586', // personal owner
  'f48875e828a1a32f5c9e9ab24b6d738f42aff9e52620ca728a76b7a5eafdeacb', // business owner
]);

export async function isBootstrapOwnerEmail(email: string | null | undefined): Promise<boolean> {
  if (!email || typeof crypto === 'undefined' || !crypto.subtle) return false;
  const normalized = email.trim().toLowerCase();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return OWNER_EMAIL_SHA256_ALLOWLIST.has(hex);
}

export type UserRole = 'owner' | 'User' | null;

export interface AuthUser {
  sub: string;
  /** Alias for Auth0 `sub` so legacy callers reading `user.uid` continue to work during migration. */
  uid: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  photoURL: string | null;
}

export interface AuthContextType {
  user: AuthUser | null;
  role: UserRole;
  isVerifiedOwner: boolean;
  loading: boolean;
  login: () => Promise<void>;
  logout: () => Promise<void>;
  getIdToken: () => Promise<string | null>;
}

/**
 * Pass-through kept for backward compatibility; Auth0Provider in pages/_app.tsx
 * is now the single auth provider.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export function useAuth(): AuthContextType {
  const {
    user: auth0User,
    role: rawRole,
    isVerifiedOwner,
    isLoading,
    login: auth0Login,
    logout: auth0Logout,
  } = useUserRole();

  const user = useMemo<AuthUser | null>(() => {
    if (!auth0User) return null;
    const sub = String(auth0User.sub || (auth0User.email ? `auth0|${auth0User.email}` : ''));
    if (!sub) return null;
    return {
      sub,
      uid: sub,
      email: typeof auth0User.email === 'string' ? auth0User.email : null,
      emailVerified: auth0User.email_verified === true,
      displayName: typeof auth0User.name === 'string' ? auth0User.name : null,
      photoURL: typeof auth0User.picture === 'string' ? auth0User.picture : null,
    };
  }, [auth0User]);

  const role: UserRole = isVerifiedOwner ? 'owner' : rawRole ? 'User' : null;

  const login = useCallback(async () => {
    auth0Login();
  }, [auth0Login]);

  const logout = useCallback(async () => {
    auth0Logout();
  }, [auth0Logout]);

  const getIdToken = useCallback(async () => null, []);

  return {
    user,
    role,
    isVerifiedOwner,
    loading: isLoading,
    login,
    logout,
    getIdToken,
  };
}
