import { request } from "node:https";
import { isIP } from "node:net";

/**
 * HTTPS to an address that was already checked, with the name kept for TLS: the name is not
 * resolved again, so an answer of the DNS that changes in between leads nowhere. The certificate
 * is always validated and no redirect is followed. Whoever calls checks the address first.
 */

export type WebAnswer = {
  status: number;
  headers: Record<string, string>;
  body: string;
  bytes?: Uint8Array;
};

export class AnswerTooLong extends Error {}

export function pinnedRequest(to: {
  address: string;
  host: string;
  port: number;
  path: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  maxBytes: number;
  /** A file: as `bytes`, and not as text. */
  binary?: boolean;
  /** Without a word from the server. */
  timeoutMs: number;
  /** Ends it whatever the server does. */
  signal?: AbortSignal;
  /** The only authority accepted, instead of the public ones. */
  ca?: string;
}): Promise<WebAnswer> {
  const headers: Record<string, string> = {
    ...to.headers,
    host: to.port === 443 ? to.host : `${to.host}:${to.port}`,
  };
  if (to.body !== undefined) headers["content-length"] = String(Buffer.byteLength(to.body));
  return new Promise<WebAnswer>((resolve, reject) => {
    const req = request(
      {
        host: to.address,
        // TLS takes no address as a name; without one, the certificate has to be of the address.
        servername: isIP(to.host) ? "" : to.host,
        port: to.port,
        path: to.path,
        method: to.method,
        headers,
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
        timeout: to.timeoutMs,
        ca: to.ca,
        signal: to.signal,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.byteLength;
          if (size > to.maxBytes) {
            req.destroy();
            reject(new AnswerTooLong());
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          const flat: Record<string, string> = {};
          for (const [name, value] of Object.entries(response.headers))
            if (value !== undefined) flat[name] = Array.isArray(value) ? value.join(", ") : value;
          const bytes = Buffer.concat(chunks);
          resolve({
            status: response.statusCode ?? 0,
            headers: flat,
            body: to.binary ? "" : bytes.toString("utf8"),
            bytes: to.binary ? bytes : undefined,
          });
        });
        response.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (to.body !== undefined) req.write(to.body);
    req.end();
  });
}
