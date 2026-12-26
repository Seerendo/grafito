import type { Sql } from "@/lib/db";
import {
  AGENT_A_MINUTE,
  AGENT_AT_ONCE,
  AGENT_BAD_A_MINUTE,
  AGENT_BYTES,
  AGENT_WAIT_MS,
} from "../../domain/federation/agents.ts";
import { isLightHub } from "../../domain/federation/light.ts";
import { federationMode } from "../../domain/federation/mode.ts";
import { type AgentCaller, readAgentKey } from "./agents.ts";
import { within } from "./body.ts";
import { limiter } from "./limiter.ts";
import { peopleOn } from "./peers.ts";

/**
 * /api/federation/mcp: the assistant of somebody of another instance reads here. Its key opens
 * nothing else, and nothing else opens this.
 */

/** What the rest of Grafito does (routes/api/federation/mcp.ts). */
export type AgentParts = {
  /** The answer of the protocol; null when there is nothing to say. */
  answer(sql: Sql, who: AgentCaller, body: unknown): Promise<object | null>;
  /** How many of that name this minute among all the copies of the app; null, without Redis. */
  count(name: string): Promise<number | null>;
};

const perAddress = limiter(600);
const badKeys = limiter(AGENT_BAD_A_MINUTE);
const perPerson = limiter(AGENT_A_MINUTE);
const running = new Map<string, number>();

/** An assistant asks several things at once: the ones that do not fit wait a little. */
async function room(instance: string): Promise<boolean> {
  const until = Date.now() + AGENT_WAIT_MS;
  while ((running.get(instance) ?? 0) >= AGENT_AT_ONCE) {
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  running.set(instance, (running.get(instance) ?? 0) + 1);
  return true;
}

export async function agentDoor(
  request: Request,
  address: string,
  getSql: () => Promise<Sql>,
  parts: AgentParts,
): Promise<Response> {
  const say = (status: number, body: object | null, more: Record<string, string> = {}) =>
    new Response(body && JSON.stringify(body), {
      status,
      headers: {
        "cache-control": "no-store",
        ...(body ? { "content-type": "application/json" } : {}),
        ...more,
      },
    });
  const busy = () => say(429, { error: "busy" }, { "retry-after": "60" });
  if (federationMode(process.env.FEDERATION_MODE) === "standalone" || isLightHub(process.env))
    return say(404, { error: "not_found" });
  if (!perAddress(address)) return busy();
  let instance = "";
  try {
    const sql = await getSql();
    if (!(await peopleOn(sql))) return say(404, { error: "not_found" });
    if (request.method !== "POST") return say(405, null, { allow: "POST" });
    const key = /^Bearer +([\w-]{1,200})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    // For programs: a page always says where it is from.
    const who = key && !request.headers.has("origin") ? await readAgentKey(sql, key) : null;
    if (!who)
      return badKeys(address)
        ? say(401, { error: "refused" }, { "www-authenticate": 'Bearer realm="grafito"' })
        : busy();
    const here = perPerson(who.guestId);
    const everywhere = await parts.count(`agent:${who.guestId}`).catch(() => null);
    if (!here || (everywhere ?? 0) > AGENT_A_MINUTE) return busy();
    const text = await within(request, AGENT_BYTES);
    if (text === null) return say(413, { error: "too_large" });
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return say(400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
    }
    // One for each request, so that the limits count them. The protocol no longer has them either.
    if (Array.isArray(body))
      return say(400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request" },
      });
    if (!(await room(who.instanceId))) return busy();
    instance = who.instanceId;
    const answer = await parts.answer(sql, who, body);
    return answer ? say(200, answer) : say(202, null);
  } catch (error) {
    // Its name and no more: the text of an error may carry what was searched.
    console.error("[federation] mcp", error instanceof Error ? error.name : "error");
    return say(503, { error: "unavailable" });
  } finally {
    if (instance) {
      const left = running.get(instance)! - 1;
      if (left) running.set(instance, left);
      else running.delete(instance);
    }
  }
}
