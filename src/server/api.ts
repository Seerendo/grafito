import { MasterKeyMissing } from "./file-crypto/file-keys";
import { DamagedFile } from "./file-crypto/tink-stream";
import type { Sql } from "@/lib/db";
import { assertLease, visitGoesOn } from "@/server/lease";
import { readUserProfile, type UserProfile } from "@/server/profile";
import { resolveToken, TOKEN_PREFIX } from "@/server/api-tokens";
import { VaultError } from "@/server/vault";
import { noteAccess, requestIp } from "@/server/audit";
import { tokenRefusal, type TokenSurface } from "@/domain/token-scope";

/**
 * Server HTTP helpers. Authenticate personal gft_ bearer tokens first, then active browser
 * cookie/session-bearer leases. Cookie-authenticated scripted requests require the same origin.
 */

export type ApiCaller = {
  sql: Sql;
  userId: string;
  profile: UserProfile;
  via: "token" | "session";
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function apiError(status: number, message: string): Response {
  return json({ error: message }, status);
}

/** Convert known failures into HTTP responses. */
export function failure(error: unknown): Response {
  if (error instanceof Response) return error;
  if (error instanceof VaultError) return apiError(error.status, error.message);
  // Text Postgres cannot keep (a null character): what was sent is wrong, not the server.
  if (["22021", "22P05"].includes((error as { code?: string } | null)?.code ?? ""))
    return apiError(400, "El texto tiene caracteres que no se pueden guardar.");
  console.error("[api]", error);
  if (error instanceof MasterKeyMissing || error instanceof DamagedFile)
    return apiError(503, error.message);
  return apiError(500, "Error interno.");
}

function sameSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  return !site || site === "same-origin" || site === "none";
}

/** Whose request each profile belongs to, so a refusal can say who, from where and what for. */
const askedBy = new WeakMap<UserProfile, { sql: Sql; userId: string; request: Request }>();

function known(caller: ApiCaller, request: Request): ApiCaller {
  askedBy.set(caller.profile, { sql: caller.sql, userId: caller.userId, request });
  return caller;
}

/** Audit a refused request: the route, never its query, which can carry tokens. */
export function noteDenied(
  sql: Sql,
  request: Request,
  detail: string,
  actor: { actorId?: string; actorName?: string } = {},
  area = "API",
): void {
  noteAccess(sql, {
    ...actor,
    action: "denied",
    outcome: "denied",
    area,
    target: `${request.method} ${new URL(request.url).pathname}`,
    detail,
    ip: requestIp(request),
  });
}

/** Resolve the caller or throw a ready-to-return 401/403 Response. */
export async function apiCaller(
  request: Request,
  surface: TokenSurface = "rest",
): Promise<ApiCaller> {
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const header = request.headers.get("authorization") ?? "";
  const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (bearer.startsWith(TOKEN_PREFIX)) {
    const token = await resolveToken(sql, bearer);
    if (!token) {
      noteDenied(sql, request, "Token no válido.");
      throw apiError(401, "Token no válido.");
    }
    const { userId } = token;
    const refusal = tokenRefusal(token, surface, request.method);
    if (refusal) {
      noteDenied(sql, request, refusal, { actorId: userId });
      throw apiError(403, refusal);
    }
    const profile = await readUserProfile(sql, userId);
    return known({ sql, userId, profile, via: "token" }, request);
  }
  if (!bearer && !sameSite(request)) throw apiError(403, "Petición de otro sitio.");
  const { sessionUser } = await import("@/lib/auth/verify.server");
  const user = await sessionUser(request.headers);
  if (!user) throw apiError(401, "Inicia sesión o usa un token personal.");
  const lease = await assertLease(sql, user.id);
  if (!lease.ok) throw apiError(401, "La sesión venció.");
  const profile = await readUserProfile(sql, user.id);
  return known({ sql, userId: user.id, profile, via: "session" }, request);
}

/**
 * What a signed link lets a person do ends with their visit, when they are of another instance:
 * the link itself lasts longer (server/lease.ts).
 */
export async function requireVisit(sql: Sql, userId: string): Promise<void> {
  if (!(await visitGoesOn(sql, userId)))
    throw apiError(403, "Tu visita a esta instancia terminó. Vuelve a entrar.");
}

export function requirePermission(profile: UserProfile, key: string, message: string): void {
  if (profile.isAdmin || profile.permissions.includes(key)) return;
  const asked = askedBy.get(profile);
  if (asked) noteDenied(asked.sql, asked.request, message, { actorId: asked.userId });
  throw apiError(403, message);
}

export async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw apiError(400, "El cuerpo debe ser JSON.");
  }
}
