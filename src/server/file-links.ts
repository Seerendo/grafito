import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * HMAC-signed file links/tokens encode owner, capabilities and expiry after permission checks.
 * They support image/iframe requests without cookies and WOPI read/write access.
 */

const TTL_SECONDS = 60 * 60;

let fallback: Buffer | null = null;

function secret(): Buffer {
  const raw = process.env.BETTER_AUTH_SECRET?.trim() || process.env.GRAFITO_ENCRYPTION_KEY?.trim();
  if (raw) return createHash("sha256").update(`grafito-file-links:${raw}`).digest();
  // Without a configured secret, use a per-process secret; restart invalidates links.
  fallback ??= randomBytes(32);
  return fallback;
}

function hmac(value: string): string {
  return createHmac("sha256", secret()).update(value).digest("base64url");
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function signature(
  docId: string,
  ownerId: string,
  expires: number,
  download: boolean,
  shareId: string,
  userId: string,
): string {
  const base = `${docId}.${ownerId}.${expires}.${download ? 1 : 0}`;
  return hmac(`${base}${shareId ? `.share:${shareId}` : ""}${userId ? `.for:${userId}` : ""}`);
}

export function signedFileUrl(
  docId: string,
  ownerId: string,
  download = false,
  /** Share the link was issued through; the file is served only while it still covers it. */
  shareId = "",
  /** Person it was given to, when not everyone in the share reads the same documents. */
  userId = "",
): string {
  const expires = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  const params = new URLSearchParams({
    o: ownerId,
    e: String(expires),
    s: signature(docId, ownerId, expires, download, shareId, userId),
  });
  if (download) params.set("d", "1");
  if (shareId) params.set("h", shareId);
  if (userId) params.set("u", userId);
  return `/api/files/${encodeURIComponent(docId)}?${params}`;
}

/** Valid signed-link owner and download permission, or null. */
export function verifyFileUrl(
  docId: string,
  params: URLSearchParams,
): { ownerId: string; download: boolean; shareId: string; userId: string } | null {
  const ownerId = params.get("o");
  const expires = Number(params.get("e"));
  const given = params.get("s");
  const download = params.get("d") === "1";
  const shareId = params.get("h") ?? "";
  const userId = params.get("u") ?? "";
  if (!ownerId || !given || !Number.isFinite(expires) || expires * 1000 < Date.now()) return null;
  return same(signature(docId, ownerId, expires, download, shareId, userId), given)
    ? { ownerId, download, shareId, userId }
    : null;
}

/** Signed base64url data.signature token with expiry in seconds, used as WOPI access_token. */
export function signToken<T extends object>(
  data: T,
  ttlSeconds: number,
): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + ttlSeconds * 1000;
  const body = Buffer.from(JSON.stringify({ ...data, exp: expiresAt })).toString("base64url");
  return { token: `${body}.${hmac(`token.${body}`)}`, expiresAt };
}

export function readToken<T extends object>(token: string): T | null {
  const [body, given] = token.split(".");
  if (!body || !given || !same(hmac(`token.${body}`), given)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T & {
      exp?: number;
    };
    return typeof data.exp === "number" && data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}
