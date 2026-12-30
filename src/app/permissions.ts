import { useSyncExternalStore } from "react";
import type { PermissionKey } from "@/domain/permissions";

/**
 * Client permissions loaded by AccessGate and refreshed by SessionWatch on each pulse. Role
 * changes apply without signing in again; permissions default to denied while loading. Server
 * functions enforce authorization independently.
 */
type Grants = { all: boolean; keys: ReadonlySet<string>; off: ReadonlySet<string> };

const NONE: Grants = { all: false, keys: new Set(), off: new Set() };

let grants: Grants = NONE;
let version = 0;
const listeners = new Set<() => void>();

function emit(): void {
  version += 1;
  listeners.forEach((listener) => listener());
}

const equal = (one: ReadonlySet<string>, other: ReadonlySet<string>) =>
  one.size === other.size && [...other].every((key) => one.has(key));

export function setPermissions(next: {
  isAdmin: boolean;
  permissions: readonly string[];
  off?: readonly string[];
}): void {
  const keys = new Set(next.permissions);
  const off = new Set(next.off);
  // Administrators hold every permission whatever keys come along: the session pulse sends
  // none and the profile sends all, and treating that as a change re-rendered the whole vault.
  const same =
    grants.all === next.isAdmin &&
    equal(grants.off, off) &&
    (next.isAdmin || equal(grants.keys, keys));
  if (same) return;
  grants = { all: next.isAdmin, keys, off };
  emit();
}

export function clearPermissions(): void {
  if (grants === NONE) return;
  grants = NONE;
  emit();
}

/** One-time permission lookup outside React, such as stores. */
export function can(key: PermissionKey): boolean {
  return !grants.off.has(key) && (grants.all || grants.keys.has(key));
}

/** Whether their role has it, although what it opens may be off now. */
export function inRole(key: string): boolean {
  return grants.all || grants.keys.has(key) || grants.off.has(key);
}

/** Whether what it opens is off for them. */
export const isClosed = (key: string): boolean => grants.off.has(key);

export function subscribePermissions(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Permission checker for components using several keys; rerenders on role changes. */
export function usePermissions(): (key: PermissionKey) => boolean {
  useSyncExternalStore(
    subscribePermissions,
    () => version,
    () => 0,
  );
  return can;
}

/** Whether the current user has this permission, updated when their role changes. */
export function useCan(key: PermissionKey): boolean {
  return useSyncExternalStore(
    subscribePermissions,
    () => can(key),
    () => false,
  );
}
