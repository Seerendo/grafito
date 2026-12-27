import { ANSWER_BYTES } from "../../domain/federation/message.ts";
import { hostOf, safeAddress, Unreached, whyUnreached } from "../outgoing.ts";
import { pinnedRequest } from "../pinned-request.ts";

/** The connections of a node to its Hub: the only ones the federation opens. */

export type HubAddress = { url: string; caPem: string | null; allowPrivate: boolean };
export type Transport = (
  hub: HubAddress,
  path: string,
  message: string,
  limits?: { timeoutMs?: number; signal?: AbortSignal },
) => Promise<{ status: number; body: string }>;

export { Unreached as HubUnreachable, type Unreachable } from "../outgoing.ts";

const TIMEOUT_MS = 15_000;

export const callHub: Transport = async (
  hub,
  path,
  message,
  { timeoutMs = TIMEOUT_MS, signal } = {},
) => {
  const url = new URL(hub.url);
  const host = hostOf(url);
  const address = await safeAddress(host, hub.allowPrivate);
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
    throw new Unreached(whyUnreached(error));
  }
};
