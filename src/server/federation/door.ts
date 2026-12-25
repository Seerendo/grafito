import type { Sql } from "@/lib/db";
import type { FederationErrorCode } from "../../domain/federation/errors.ts";
import { federationMode } from "../../domain/federation/mode.ts";
import { requestBytes } from "../../domain/federation/message.ts";
import { requestIp } from "../audit.ts";
import { ACTIONS, type Action, answerNode } from "./hub.ts";
import { limiter } from "./limiter.ts";
import { sweepNonces } from "./signing.ts";

/**
 * What answers at /api/federation/v1 (src/routes/api/federation). Only a Hub has it: anywhere
 * else the address does not exist. The limits come before any signature is checked.
 */

const SWEEP_MS = 10 * 60_000;

const enrollsPerAddress = limiter(10);
const enrolls = limiter(60);
/**
 * Several nodes may come out through one address. A hundred nodes make some 350 a minute, and behind a proxy that Grafito does not know all of them
 * come from the same address.
 */
const perAddress = limiter(3000);

const answer = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const refuse = (code: FederationErrorCode, status: number) => answer({ error: { code } }, status);

/** The body, or null when it is longer than a message may be, without reading the rest. */
async function readMessage(request: Request, most: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > most) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > most) return null;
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
    const message = await readMessage(request, requestBytes(action));
    if (message === null) return refuse("too_large", 413);
    const sql = await getSql();
    if (Date.now() - swept > SWEEP_MS) {
      swept = Date.now();
      await sweepNonces(sql);
    }
    const reply = await answerNode(sql, action, message, { signal: request.signal });
    return answer(reply.body, reply.status);
  } catch (error) {
    // The name and no more: the text of an error may carry what was sent.
    console.error("[federation]", action, error instanceof Error ? error.name : "error");
    return refuse("busy", 503);
  }
}
