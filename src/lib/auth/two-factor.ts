import { authClient } from "./client";
import { bearerHeader, rememberBearerFrom } from "./bearer";

/** Second factor calls to /api/auth/two-factor: the code at sign-in, and turning it on and off. */

type Result<T> = ({ ok: true } & T) | { ok: false; code: string };

/** The pending sign-in, for browsers that drop the cookie; see two-factor.server.ts. */
const PENDING_HEADER = "x-two-factor-pending";

async function post<T>(
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
): Promise<Result<T>> {
  const response = await fetch(`/api/auth/two-factor/${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const answer = (await response.json().catch(() => null)) as (T & { code?: string }) | null;
  if (!response.ok)
    return {
      ok: false,
      code: response.status === 429 ? "TOO_MANY_REQUESTS" : (answer?.code ?? ""),
    };
  rememberBearerFrom(response);
  return { ok: true, ...(answer as T) };
}

/** The pending sign-in when the password was right and a code is missing; null otherwise. */
export async function pendingSecondFactor(response: Response): Promise<string | null> {
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { twoFactorRedirect?: boolean } | null;
  return body?.twoFactorRedirect ? (response.headers.get(PENDING_HEADER) ?? "") : null;
}

/** Complete a sign-in with the app's six digits or a recovery code. */
export async function completeSignIn(
  pending: string,
  code: string,
): Promise<Result<Record<never, never>>> {
  const digits = code.replace(/\s+/g, "");
  const app = /^\d{6}$/.test(digits);
  const result = await post<Record<never, never>>(
    app ? "verify-totp" : "verify-backup-code",
    { code: digits },
    pending ? { [PENDING_HEADER]: pending } : {},
  );
  if (result.ok) authClient.$store.notify("$sessionSignal");
  return result;
}

export const startSecondFactor = (password: string) =>
  post<{ totpURI: string; backupCodes: string[] }>("enable", { password }, bearerHeader());

/** The first right code is what turns it on; it also renews this session. */
export async function confirmSecondFactor(code: string) {
  const result = await post<Record<never, never>>(
    "verify-totp",
    { code: code.replace(/\s+/g, "") },
    bearerHeader(),
  );
  if (result.ok) authClient.$store.notify("$sessionSignal");
  return result;
}

export const newRecoveryCodes = (password: string) =>
  post<{ backupCodes: string[] }>("generate-backup-codes", { password }, bearerHeader());

export async function stopSecondFactor(password: string) {
  const result = await post<Record<never, never>>("disable", { password }, bearerHeader());
  if (result.ok) authClient.$store.notify("$sessionSignal");
  return result;
}
