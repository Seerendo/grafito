import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { classifyIp } from "../../domain/mail/hosts.ts";
import { ANSWER_BYTES } from "../../domain/federation/message.ts";
import { internalHostReason } from "../internal-host.ts";
import { pinnedRequest } from "../pinned-request.ts";

/** The connections of a node to its Hub: the only ones the federation opens. */

export type HubAddress = { url: string; caPem: string | null; allowPrivate: boolean };
export type Transport = (
  hub: HubAddress,
  path: string,
  message: string,
  limits?: { timeoutMs?: number; signal?: AbortSignal },
) => Promise<{ status: number; body: string }>;

/** Why the Hub could not be reached: a code the screens explain. */
export type Unreachable =
  "not_found" | "forbidden_address" | "private_address" | "certificate" | "timeout" | "connection";

export class HubUnreachable extends Error {
  readonly reason: Unreachable;
  constructor(reason: Unreachable) {
    super(`hub unreachable: ${reason}`);
    this.reason = reason;
  }
}

const TIMEOUT_MS = 15_000;

/** The address to connect to. Every one the name has must be allowed, and only one is used. */
async function resolve(host: string, allowPrivate: boolean): Promise<string> {
  // The same machine is never a Hub, not even with GRAFITO_LOCAL_PROVIDERS.
  if (internalHostReason(host, [], false)) throw new HubUnreachable("forbidden_address");
  let addresses: string[];
  try {
    addresses = isIP(host)
      ? [host]
      : (await lookup(host, { all: true, verbatim: true })).map((item) => item.address);
  } catch {
    throw new HubUnreachable("not_found");
  }
  if (!addresses.length) throw new HubUnreachable("not_found");
  for (const address of addresses) {
    const kind = classifyIp(address);
    if (kind === "private" && !allowPrivate) throw new HubUnreachable("private_address");
    if (kind !== "public" && kind !== "private") throw new HubUnreachable("forbidden_address");
  }
  return addresses[0]!;
}

export const callHub: Transport = async (
  hub,
  path,
  message,
  { timeoutMs = TIMEOUT_MS, signal } = {},
) => {
  const url = new URL(hub.url);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const address = await resolve(host, hub.allowPrivate);
  try {
    return await pinnedRequest({
      address,
      host,
      port: Number(url.port || 443),
      path,
      method: "POST",
      headers: { "content-type": "application/jose", "user-agent": "Grafito" },
      body: message,
      maxBytes: ANSWER_BYTES,
      timeoutMs,
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]),
      ca: hub.caPem ?? undefined,
    });
  } catch (error) {
    const text = `${(error as { code?: string }).code ?? ""} ${(error as Error).message}`;
    if (/CERT|self.signed|unable to verify|altnames|ISSUER|PEM/i.test(text))
      throw new HubUnreachable("certificate");
    throw new HubUnreachable(/ETIMEDOUT|timeout|ABORT/i.test(text) ? "timeout" : "connection");
  }
};
