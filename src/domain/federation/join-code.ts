import { z } from "zod";

/**
 * The joining code a Hub shows once and the administrator of a node pastes. It carries who the Hub
 * is, key included, so the node trusts only the Hub that wrote it, whoever answers at that
 * address. The secret is never sent: the node proves that it has it.
 */

const PREFIX = "grafito-join1-";

const shape = z.object({
  u: z.string().max(300),
  h: z.uuid(),
  k: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  i: z.uuid(),
  s: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export type JoinCode = {
  url: string;
  hubId: string;
  hubKey: string;
  inviteId: string;
  secret: string;
};

/** The address of a Hub: https and nothing after the host. Null when it is not one. */
export function hubAddress(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    return null;
  return url.pathname === "/" ? url.origin : null;
}

export function writeJoinCode(code: JoinCode): string {
  const text = JSON.stringify({
    u: code.url,
    h: code.hubId,
    k: code.hubKey,
    i: code.inviteId,
    s: code.secret,
  });
  return `${PREFIX}${btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
}

/** Spaces and line breaks of a paste do not matter. */
export function readJoinCode(value: string): JoinCode | null {
  const clean = value.replace(/\s+/g, "");
  if (!clean.startsWith(PREFIX) || clean.length > 2000) return null;
  try {
    const text = atob(clean.slice(PREFIX.length).replaceAll("-", "+").replaceAll("_", "/"));
    const read = shape.parse(JSON.parse(text));
    const url = hubAddress(read.u);
    return url ? { url, hubId: read.h, hubKey: read.k, inviteId: read.i, secret: read.s } : null;
  } catch {
    return null;
  }
}

/** A fingerprint in groups, to compare it by eye or over the telephone. */
export function fingerprint(keyId: string): string {
  return (keyId.slice(0, 32).match(/.{4}/g) ?? []).join(" ");
}
