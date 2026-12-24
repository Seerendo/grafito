import type { Sql } from "@/lib/db";
import type { FederationErrorCode } from "../../domain/federation/errors.ts";
import { federationMode } from "../../domain/federation/mode.ts";
import { REQUEST_BYTES } from "../../domain/federation/message.ts";
import { requestIp } from "../audit.ts";
import { ACTIONS, type Action, answerNode } from "./hub.ts";
import { sweepNonces } from "./signing.ts";

/**
 * What answers at /api/federation/v1 (src/routes/api/federation). Only a Hub has it: anywhere
 * else the address does not exist. The limits come before any signature is checked.
 */

const MINUTE = 60_000;
const SWEEP_MS = 10 * MINUTE;

/** At most `most` a minute for each name. In the memory of this process. */
function limiter(most: number): (name: string) => boolean {
  const seen = new Map<string, { since: number; count: number }>();
  return (name) => {
    const now = Date.now();
    const entry = seen.get(name);
    if (!entry || now - entry.since > MINUTE) {
      if (seen.size > 5000) seen.clear();
      seen.set(name, { since: now, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= most;
  };
}

const enrollsPerAddress = limiter(10);
const enrolls = limiter(60);
/** Several nodes may come out through one address. */
const perAddress = limiter(300);

const answer = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const refuse = (code: FederationErrorCode, status: number) => answer({ error: { code } }, status);

/** The body, or null when it is longer than a message may be, without reading the rest. */
async function readMessage(request: Request): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > REQUEST_BYTES) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > REQUEST_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("latin1");
}

let swept = 0;

export async function federationDoor(
  request: Request,
  name: string,
  getSql: () => Promise<Sql>,
): Promise<Response> {
  const action = ACTIONS.find((item): item is Action => item === name);
  if (!action || federationMode(process.env.FEDERATION_MODE) !== "hub")
    return answer({ error: "No encontrado." }, 404);
  const ip = requestIp(request);
  if (!perAddress(ip) || (action === "enroll" && !(enrollsPerAddress(ip) && enrolls(""))))
    return refuse("rate_limited", 429);
  try {
    const message = await readMessage(request);
    if (message === null) return refuse("too_large", 413);
    const sql = await getSql();
    if (Date.now() - swept > SWEEP_MS) {
      swept = Date.now();
      await sweepNonces(sql);
    }
    const reply = await answerNode(sql, action, message);
    return answer(reply.body, reply.status);
  } catch (error) {
    // The name and no more: the text of an error may carry what was sent.
    console.error("[federation]", action, error instanceof Error ? error.name : "error");
    return refuse("busy", 503);
  }
}
