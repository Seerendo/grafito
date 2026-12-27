import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { classifyIp } from "../domain/mail/hosts.ts";
import { internalHostReason } from "./internal-host.ts";

/** Where the server may connect to on its own: the address is checked once found, and that one is used. */

/** Why another machine could not be reached: a code the screens explain. */
export type Unreachable =
  "not_found" | "forbidden_address" | "private_address" | "certificate" | "timeout" | "connection";

export class Unreached extends Error {
  readonly reason: Unreachable;
  constructor(reason: Unreachable) {
    super(`unreachable: ${reason}`);
    this.reason = reason;
  }
}

export const hostOf = (url: URL): string => url.hostname.toLowerCase().replace(/^\[|\]$/g, "");

/** The address to connect to. Every one the name has must be allowed, and only one is used. */
export async function safeAddress(host: string, allowPrivate: boolean): Promise<string> {
  // The same machine is never one of them, not even with GRAFITO_LOCAL_PROVIDERS.
  if (internalHostReason(host, [], false)) throw new Unreached("forbidden_address");
  let addresses: string[];
  try {
    addresses = isIP(host)
      ? [host]
      : (await lookup(host, { all: true, verbatim: true })).map((item) => item.address);
  } catch {
    throw new Unreached("not_found");
  }
  if (!addresses.length) throw new Unreached("not_found");
  for (const address of addresses) {
    const kind = classifyIp(address);
    if (kind === "private" && !allowPrivate) throw new Unreached("private_address");
    if (kind !== "public" && kind !== "private") throw new Unreached("forbidden_address");
  }
  return addresses[0]!;
}

/** What went wrong in a connection, as a code. */
export function whyUnreached(error: unknown): Unreachable {
  const text = `${(error as { code?: string }).code ?? ""} ${(error as Error).message}`;
  if (/CERT|self.signed|unable to verify|altnames|ISSUER|PEM/i.test(text)) return "certificate";
  return /ETIMEDOUT|timeout|ABORT/i.test(text) ? "timeout" : "connection";
}
