import { decrypt, encrypt, isSealed } from "../../server/crypto.ts";

/**
 * The secrets inside auth_provider.config (the LDAP service password and the OAuth/SSO client
 * secrets), sealed with GRAFITO_ENCRYPTION_KEY like every other stored credential. Rows written
 * before this held them as plain text: those are still read, and secret-rotation.ts seals them.
 */

export const PROVIDER_SECRETS = ["bindPassword", "clientSecret"] as const;

/**
 * `stored` is the raw config being replaced: a secret in it that cannot be opened now (the key is
 * missing or is not this database's) is kept as it is instead of being saved as empty.
 */
export function sealProviderConfig<T extends object>(
  config: T,
  stored: Record<string, unknown> = {},
): T {
  const sealed = { ...config } as Record<string, unknown>;
  for (const key of PROVIDER_SECRETS) {
    const value = sealed[key];
    const before = stored[key];
    if (typeof value === "string" && value) sealed[key] = encrypt(value);
    else if (value === "" && typeof before === "string" && isSealed(before)) sealed[key] = before;
  }
  return sealed as T;
}

/** A secret that opens with neither key reads as empty: the provider asks for it again. */
export function openProviderConfig<T extends object>(config: T): T {
  const opened = { ...config } as Record<string, unknown>;
  for (const key of PROVIDER_SECRETS) {
    const value = opened[key];
    if (typeof value !== "string" || !isSealed(value)) continue;
    try {
      opened[key] = decrypt(value);
    } catch {
      opened[key] = "";
    }
  }
  return opened as T;
}
