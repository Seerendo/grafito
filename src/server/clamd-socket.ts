import net from "node:net";
import { parseClamdReply, type ScanVerdict } from "../domain/clamav.ts";

/**
 * clamd over TCP: INSTREAM scans and PING. Kept free of app imports so tests can run it
 * against a fake clamd.
 */

export type ClamdEndpoint = { host: string; port: number };

const NUL = String.fromCharCode(0);

/** Scan the contents: at once, or as they are read (a large file is never whole in memory). */
export async function scanBytes(
  bytes: Uint8Array | AsyncIterable<Uint8Array>,
  endpoint: ClamdEndpoint,
  timeoutMs = 60_000,
): Promise<{ verdict: ScanVerdict; signature: string; detail: string }> {
  const text = await clamCommand(endpoint, instream(bytes), timeoutMs);
  return parseClamdReply(text);
}

/** zINSTREAM, chunks prefixed by four-byte lengths, and a final empty chunk. */
async function* instream(
  bytes: Uint8Array | AsyncIterable<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  yield Buffer.from(`zINSTREAM${NUL}`);
  const size = 64 * 1024;
  for await (const piece of bytes instanceof Uint8Array ? [bytes] : bytes)
    for (let offset = 0; offset < piece.length; offset += size) {
      const slice = piece.subarray(offset, offset + size);
      const length = Buffer.alloc(4);
      length.writeUInt32BE(slice.length, 0);
      yield length;
      yield slice;
    }
  yield Buffer.alloc(4);
}

export function clamCommand(
  endpoint: ClamdEndpoint,
  payload: Buffer | AsyncIterable<Uint8Array>,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: endpoint.host, port: endpoint.port });
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (error?: Error, text?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(text ?? "");
    };
    const timer = setTimeout(
      () => finish(new Error("El antivirus no contestó a tiempo.")),
      timeoutMs,
    );
    // clamd may close right after its reply (a hit, or a size-limit error): a reset that comes
    // after the reply must not hide it.
    socket.on("error", (error) =>
      chunks.length > 0 ? finish(undefined, Buffer.concat(chunks).toString("utf8")) : finish(error),
    );
    socket.on("close", () => {
      if (chunks.length > 0) finish(undefined, Buffer.concat(chunks).toString("utf8"));
    });
    // No encoding is set, so chunks are Buffers (Node 26 types allow strings too).
    socket.on("data", (data: Buffer | string) => {
      const chunk = typeof data === "string" ? Buffer.from(data) : data;
      chunks.push(chunk);
      if (chunk.includes(0)) socket.end();
    });
    socket.on("end", () => finish(undefined, Buffer.concat(chunks).toString("utf8")));
    const send = async () => {
      if (Buffer.isBuffer(payload)) {
        socket.write(payload);
        return;
      }
      for await (const piece of payload) {
        // clamd can answer before the end (a file over its limit): nothing else to send.
        if (settled || chunks.length > 0 || socket.destroyed) return;
        if (!socket.write(piece))
          await new Promise<void>((next) => {
            const go = () => {
              for (const event of ["drain", "close", "error"]) socket.off(event, go);
              next();
            };
            for (const event of ["drain", "close", "error"]) socket.once(event, go);
          });
      }
    };
    socket.on("connect", () => {
      // Contents that could not be read to the end are not scanned: the final chunk was not sent.
      send().catch((error: unknown) =>
        finish(error instanceof Error ? error : new Error(String(error))),
      );
    });
  });
}
