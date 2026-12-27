/** Webhooks of the projects: what is sent and when it is tried again. The signature is that of Standard Webhooks. */

export const HOOK_TIMEOUT_MS = 10_000;
const MINUTE = 60_000;
/** After each one that fails; after the last it is given up, some fifteen hours later. */
export const HOOK_WAITS = [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * 60 * MINUTE, 12 * 60 * MINUTE];
/** So many given up one after another, and the address is turned off. */
export const HOOK_GIVEN_UP = 10;
export const MOST_HOOKS = 50;

/** Why an address is not taken, before looking for it; null: it can be. */
export function hookUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "Escribe una dirección completa, que empiece por https://.";
  }
  if (url.protocol !== "https:") return "La dirección tiene que empezar por https://.";
  if (url.username || url.password)
    return "La dirección no puede llevar usuario ni contraseña: se verían en ella.";
  if (raw.length > 1000) return "La dirección es demasiado larga.";
  return null;
}

/** The address as it is shown: what follows may carry a key. */
export function shownUrl(raw: string): string {
  const url = new URL(raw);
  const more = url.pathname !== "/" || url.search ? "/…" : "";
  return `${url.origin}${more}`;
}

/** What to do with an answer: 410 says that nobody listens there any more. */
export function hookAnswer(status: number): "sent" | "gone" | "again" {
  if (status >= 200 && status < 300) return "sent";
  return status === 410 ? "gone" : "again";
}
