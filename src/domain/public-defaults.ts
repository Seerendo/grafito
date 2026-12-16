/**
 * Passwords docker-compose.yml falls back to when .env does not set them. They are public (they
 * are in the repository), which is fine on one's own computer but not on a server other people
 * reach. Pure: the caller passes the environment and decides what to do with the list.
 */

const LOOPBACK = /^(localhost|127(?:\.\d+){3}|\[::1\]|::1)$/i;

/** Values that ship in docker-compose.yml. */
export const COMPOSE_DEFAULTS = {
  postgresPassword: "grafito",
  s3SecretKey: "grafito-secret",
  redisPassword: "grafito-redis-cambia-esto",
  grafenoToken: "grafito-grafeno-cambia-esto",
} as const;

/** True when BETTER_AUTH_URL names this machine only (or is not set). */
export function isLocalInstallation(authUrl: string | undefined): boolean {
  const raw = authUrl?.trim();
  if (!raw) return true;
  try {
    return LOOPBACK.test(new URL(raw).hostname);
  } catch {
    return false;
  }
}

/** The password in a postgres:// or redis:// address. */
function urlPassword(url: string | undefined): string | null {
  if (!url?.trim()) return null;
  try {
    return decodeURIComponent(new URL(url).password);
  } catch {
    return null;
  }
}

/**
 * The .env variables still on their public default, for an installation reachable at an address
 * other than this machine. Empty when local, or when every one was changed.
 */
export function publicDefaultsInUse(env: Record<string, string | undefined>): string[] {
  if (isLocalInstallation(env.BETTER_AUTH_URL)) return [];
  const found: string[] = [];
  if (urlPassword(env.DATABASE_URL) === COMPOSE_DEFAULTS.postgresPassword)
    found.push("POSTGRES_PASSWORD");
  if (env.S3_ENDPOINT?.trim() && env.S3_SECRET_KEY?.trim() === COMPOSE_DEFAULTS.s3SecretKey)
    found.push("S3_SECRET_KEY");
  if (urlPassword(env.REDIS_URL) === COMPOSE_DEFAULTS.redisPassword) found.push("REDIS_PASSWORD");
  if (env.GRAFENO_URL?.trim() && env.GRAFENO_TOKEN?.trim() === COMPOSE_DEFAULTS.grafenoToken)
    found.push("GRAFENO_TOKEN");
  return found;
}
