import { useEffect, useMemo, useRef } from "react";
import { authClient } from "./client";

/** Normalized user shape used throughout the application. */
export type AppUser = {
  id: string;
  displayName: string | null;
  primaryEmail: string | null;
  profileImageUrl: string | null;
};

export type CurrentUserState = {
  /** null while loading or when signed out. */
  user: AppUser | null;
  /** Session resolution is pending; a null user does not yet mean signed out. */
  isPending: boolean;
};

/**
 * The session could not be read (server restarting, network, too many requests from one
 * address): it says nothing about being signed out. Only an answer without a session, or a 401,
 * does.
 */
function sessionUnread(state: { data: unknown; error: unknown }): boolean {
  const { data, error } = state;
  return !data && !!error && (error as { status?: number }).status !== 401;
}

/** Longest wait between attempts to read a session that could not be read. */
const RETRY_MAX_MS = 10_000;

/** Ask again for a session that could not be read, until there is an answer. Mounted once. */
export function useSessionRetry(): void {
  const { data, error, refetch } = authClient.useSession();
  const unread = sessionUnread({ data, error });
  const attempts = useRef(0);
  useEffect(() => {
    if (data) attempts.current = 0;
    if (!unread) return;
    attempts.current += 1;
    const wait = Math.min(1000 * 2 ** (attempts.current - 1), RETRY_MAX_MS);
    const timer = window.setTimeout(() => void refetch(), wait);
    return () => window.clearTimeout(timer);
    // error too: each failed attempt brings its own.
  }, [data, error, unread, refetch]);
}

/**
 * Current Better Auth user and loading state. Protected screens must wait until isPending=false
 * before redirecting, avoiding false sign-in redirects on reload.
 */
export function useCurrentUserState(): CurrentUserState {
  const { data, error, isPending: reading } = authClient.useSession();
  const isPending = reading || sessionUnread({ data, error });
  const id = data?.user.id;
  const displayName = data?.user.name ?? null;
  const primaryEmail = data?.user.email ?? null;
  const profileImageUrl = data?.user.image ?? null;
  const user = useMemo<AppUser | null>(
    () => (id ? { id, displayName, primaryEmail, profileImageUrl } : null),
    [id, displayName, primaryEmail, profileImageUrl],
  );
  return useMemo(() => ({ user, isPending }), [user, isPending]);
}

/** Current user shortcut; null means loading or signed out. */
export function useCurrentUser(): AppUser | null {
  return useCurrentUserState().user;
}
