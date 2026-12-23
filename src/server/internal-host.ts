/**
 * Addresses the server must not call on someone's behalf (SSO and LDAP providers): the app's own
 * deployment services, link-local addresses and this machine. Relative imports support Node tests.
 */

/** Compose service names and the application container hostname. */
const INTERNAL_HOSTS = new Set([
  "postgres",
  "redis",
  "elasticsearch",
  "minio",
  "minio-init",
  "app",
  "keycloak",
  "openldap",
  "grafeno",
  "collabora",
  "clamav",
  "latex",
  "gateway",
  "backup",
  "backup-files",
  "mailpit",
  "livekit",
  "call-recorder",
]);

/** Link-local addresses, cloud metadata (169.254.169.254) among them. */
function linkLocal(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    /^169\.254\./.test(name) ||
    /^::ffff:169\.254\./.test(name) ||
    /^::ffff:a9fe:[0-9a-f]{1,4}$/.test(name) ||
    /^fe[89ab][0-9a-f]:/.test(name)
  );
}

/** This same machine: 127.0.0.0/8, ::1, 0.0.0.0, :: and localhost, however they are written. */
function loopback(host: string): boolean {
  let name = host.toLowerCase();
  try {
    // ldap: leaves 127.1 or 2130706433 as typed; http: turns them into 127.0.0.1.
    name = new URL(`http://${host}`).hostname;
  } catch {
    // Not an address http accepts: compared as it came.
  }
  name = name.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    /^(127|0)\.\d+\.\d+\.\d+$/.test(name) ||
    name === "::" ||
    name === "::1" ||
    /^::ffff:(127|0)\./.test(name) ||
    /^::ffff:(7f[0-9a-f]{2}|0):[0-9a-f]{1,4}$/.test(name)
  );
}

/**
 * Why the server must not call this host on an administrator's or a person's behalf: one of
 * Grafito's own services, a link-local address or this machine, where those services listen when
 * there are no containers. LAN addresses stay allowed (security findings GRAF-15 and GRAF-17), and
 * GRAFITO_LOCAL_PROVIDERS=true allows a sign-in server that really runs here. Null when it may be
 * called.
 */
export function internalHostReason(
  host: string,
  allowed: string[] = [],
  localAllowed = process.env.GRAFITO_LOCAL_PROVIDERS === "true",
): string | null {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (INTERNAL_HOSTS.has(name) && !allowed.includes(name))
    return "Esa dirección es un servicio interno de Grafito.";
  if (linkLocal(name)) return "Esa dirección es de enlace local; no se puede usar.";
  if (!localAllowed && loopback(name))
    return "Esa dirección es este mismo servidor. Si el proveedor está en él, define GRAFITO_LOCAL_PROVIDERS=true.";
  return null;
}
