import { authClient } from "./client";
import { rememberBearerFrom } from "./bearer";
import { t } from "@/app/i18n";
import type { Going, Opens } from "@/server/federation/visits";

/** Browser LDAP, OAuth and SSO sign-in. */

/** Sign in with directory username and password. */
export async function ldapSignIn(
  username: string,
  password: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const response = await fetch("/api/auth/ldap/sign-in", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null;
    return { ok: false, error: body?.message || t("Usuario o contraseña incorrectos.") };
  }
  rememberBearerFrom(response);
  authClient.$store.notify(t("$sessionSignal"));
  return { ok: true };
}

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(`/api/auth/federation/${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
const failureOf = async (response: Response) =>
  ((await response.json().catch(() => null)) as { message?: string } | null)?.message ||
  "No se pudo iniciar sesión con esa instancia.";

/** To another instance, to sign in there and come back. The error, if there is one. */
export async function signInFromHome(home: string, going: Going = {}): Promise<string | null> {
  const response = await post("start", { home, ...going });
  if (!response.ok) return t(await failureOf(response));
  window.location.assign(((await response.json()) as { url: string }).url);
  return null;
}

/** Back from it. `waiting`: who has to let them in. `open`: what they were going to. */
export async function comeIn(
  token: string,
  state: string,
): Promise<
  { ok: true; waiting: string | null; open?: Opens | null } | { ok: false; error: string }
> {
  const response = await post("sign-in", { token, state });
  if (!response.ok) return { ok: false, error: await failureOf(response) };
  const { waiting, open } = (await response.json()) as {
    waiting: string | null;
    open?: Opens | null;
  };
  if (waiting === null) rememberBearerFrom(response);
  return { ok: true, waiting, open };
}

/** Redirect to Google, GitHub, Microsoft or configured SSO. */
export async function signInWithProvider(
  provider: "google" | "github" | "microsoft" | "sso",
): Promise<string | null> {
  // The page of a journey to another instance is where they were going (routes/federation).
  const { pathname, search } = window.location;
  const going = pathname === "/federation/go";
  const urls = { callbackURL: going ? pathname + search : "/", errorCallbackURL: "/login" };
  // Since Better Auth 1.7 the OIDC provider is a social provider like the others.
  const { error } = await authClient.signIn.social({ provider, ...urls });
  return error ? error.message || t("No se pudo iniciar sesión con ese proveedor.") : null;
}

/** Display text for Better Auth's ?error= redirect. */
export function providerErrorMessage(code: string): string {
  if (code.includes("unable_to_create_user"))
    return t("Tu cuenta no tiene acceso a Grafito (dominio no permitido).");
  if (code.includes("access_denied")) return t("Cancelaste el inicio de sesión.");
  if (code.includes("account_not_linked")) return t("Ya existe otra cuenta con ese correo.");
  return t("No se pudo iniciar sesión con ese proveedor.");
}
