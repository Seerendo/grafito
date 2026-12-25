import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import { parseSurfaces, type TokenLimits, type TokenSurface } from "@/domain/token-scope";

/**
 * Personal REST tokens use gft_ followed by 43 characters. Persist only SHA-256 and a
 * recognizable prefix.
 */

export const TOKEN_PREFIX = "gft_";

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export type TokenRow = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  readOnly: boolean;
  surfaces: TokenSurface[];
};

function iso(value: unknown): string | null {
  return value ? new Date(String(value)).toISOString() : null;
}

export async function listTokens(sql: Sql, userId: string): Promise<TokenRow[]> {
  const rows = await sql<{
    id: string;
    name: string;
    prefix: string;
    created_at: unknown;
    last_used_at: unknown;
    expires_at: unknown;
    read_only: boolean;
    surfaces: string;
  }>`
    select id, name, prefix, created_at, last_used_at, expires_at, read_only, surfaces from api_token where user_id = ${userId} order by created_at desc
  `;
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: new Date(String(row.created_at)).toISOString(),
    lastUsedAt: iso(row.last_used_at),
    expiresAt: iso(row.expires_at),
    readOnly: row.read_only,
    surfaces: parseSurfaces(row.surfaces),
  }));
}

/** Create and reveal the plaintext token once. */
export async function createToken(
  sql: Sql,
  userId: string,
  name: string,
  limits: TokenLimits & { days: number },
): Promise<{ token: string; row: TokenRow }> {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const id = randomUUID();
  const prefix = token.slice(0, 10);
  const expiresAt =
    limits.days > 0 ? new Date(Date.now() + limits.days * 86_400_000).toISOString() : null;
  const clean = name.trim().slice(0, 60) || "Token";
  await sql`
    insert into api_token (id, user_id, name, prefix, token_hash, expires_at, read_only, surfaces)
    values (
      ${id}, ${userId}, ${clean}, ${prefix}, ${hash(token)},
      ${expiresAt}, ${limits.readOnly}, ${limits.surfaces.join(",")}
    )
  `;
  return {
    token,
    row: {
      id,
      name: clean,
      prefix,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      expiresAt,
      readOnly: limits.readOnly,
      surfaces: limits.surfaces,
    },
  };
}

/** Returns the name of the revoked token, or null when it was not there. */
export async function revokeToken(sql: Sql, userId: string, id: string): Promise<string | null> {
  const rows = await sql<{ name: string }>`
    delete from api_token where id = ${id} and user_id = ${userId} returning name
  `;
  return rows[0]?.name ?? null;
}

export type ResolvedToken = TokenLimits & { id: string; name: string; userId: string };

/** Resolve a token that has not expired, or null, and record its last use. */
export async function resolveToken(sql: Sql, token: string): Promise<ResolvedToken | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const rows = await sql<{
    id: string;
    name: string;
    user_id: string;
    read_only: boolean;
    surfaces: string;
    stale: boolean;
  }>`
    select t.id, t.name, t.user_id, t.read_only, t.surfaces,
      t.last_used_at is null or t.last_used_at < now() - interval '1 minute' as stale from api_token t join "user" u on u.id = t.user_id
    where t.token_hash = ${hash(token)} and (t.expires_at is null or t.expires_at > now())
      -- It works without a session, so nobody of another instance has one (guests.ts).
      and not exists (
        select 1 from app_user_role r where r.user_id = t.user_id and r.source = 'federation')
    limit 1
  `;
  const row = rows[0];
  if (!row) return null;
  // To the minute: writing it on every request would be a write to disk for each reading.
  if (row.stale) await sql`update api_token set last_used_at = now() where id = ${row.id}`;
  return {
    id: row.id,
    name: row.name,
    userId: row.user_id,
    readOnly: row.read_only,
    surfaces: parseSurfaces(row.surfaces),
  };
}
