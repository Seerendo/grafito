import type { Sql } from "@/lib/db";
import { isLightHub } from "../../domain/federation/light.ts";
import { federationMode } from "../../domain/federation/mode.ts";
import {
  answerOf,
  INSTANCE_AT_ONCE,
  PERSON_A_MINUTE,
  QUESTION_BYTES,
  questionSchema,
} from "../../domain/federation/search.ts";
import { readIdentity } from "./identity.ts";
import { limiter } from "./limiter.ts";
import { readSearchPass, searchHomes } from "./search.ts";

/**
 * POST /api/federation/search: a browser at another instance searches here for its person. It
 * opens no session and takes no cookie. The words are not written down, not even in an error.
 */

type Found = Parameters<typeof answerOf>[0];
/** What the rest of Grafito does (routes/api/federation/search.ts). */
export type SearchParts = {
  /** Only among what that person may read now. Null: they may not read, or it does not answer. */
  search(
    sql: Sql,
    userId: string,
    q: string,
  ): Promise<{ hits: Found; partial: boolean } | "refused" | "unavailable">;
  /** How many of that name this minute among all the copies of the app; null, without Redis. */
  count(name: string): Promise<number | null>;
  dir?: string;
};

/** Before looking at anything, for each address. An institution may have one for all its people. */
const perAddress = limiter(300);
const perPerson = limiter(PERSON_A_MINUTE);
const running = new Map<string, number>();

async function within(request: Request, bytes: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > bytes || !request.body) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > bytes) return null;
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

export async function searchDoor(
  request: Request,
  address: string,
  getSql: () => Promise<Sql>,
  parts: SearchParts,
): Promise<Response> {
  const headers = new Headers({ "cache-control": "no-store", vary: "Origin" });
  const say = (status: number, body: object | null) => {
    if (body) headers.set("content-type", "application/json");
    return new Response(body && JSON.stringify(body), { status, headers });
  };
  if (federationMode(process.env.FEDERATION_MODE) === "standalone" || isLightHub(process.env))
    return say(404, { error: "not_found" });
  if (!perAddress(address)) return say(429, { error: "busy" });
  let instance = "";
  try {
    const origin = request.headers.get("origin") ?? "";
    const sql = await getSql();
    const homes = await searchHomes(sql, origin);
    // A page anywhere else is told nothing: its browser does not let it read the answer.
    if (!homes.length) return say(403, { error: "refused" });
    headers.set("access-control-allow-origin", origin);
    if (request.method === "OPTIONS") {
      headers.set("access-control-allow-methods", "POST");
      headers.set("access-control-allow-headers", "authorization, content-type");
      headers.set("access-control-max-age", "600");
      return say(204, null);
    }
    const token = /^Bearer ([\w.-]{1,2000})$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const text = await within(request, QUESTION_BYTES);
    const self = await readIdentity(sql, parts.dir);
    const who = token && self ? await readSearchPass(sql, self, homes, token) : null;
    if (!who) return say(403, { error: "refused" });
    let asked: unknown;
    try {
      asked = JSON.parse(text ?? "");
    } catch {
      asked = null;
    }
    const question = questionSchema.safeParse(asked).data;
    if (!question) return say(400, { error: "invalid" });
    const here = perPerson(who.guestId);
    const everywhere = await parts.count(`search:${who.guestId}`).catch(() => null);
    if (!here || (everywhere ?? 0) > PERSON_A_MINUTE) return say(429, { error: "busy" });
    if ((running.get(who.instanceId) ?? 0) >= INSTANCE_AT_ONCE) return say(429, { error: "busy" });
    instance = who.instanceId;
    running.set(instance, (running.get(instance) ?? 0) + 1);
    const found = await parts.search(sql, who.userId, question.q);
    if (found === "refused") return say(403, { error: "refused" });
    if (found === "unavailable") return say(503, { error: "unavailable" });
    return say(200, answerOf(found.hits, found.partial));
  } catch (error) {
    // Its name and no more: the text of an error may carry what was searched.
    console.error("[federation] search", error instanceof Error ? error.name : "error");
    return say(503, { error: "unavailable" });
  } finally {
    if (instance) {
      const left = running.get(instance)! - 1;
      if (left) running.set(instance, left);
      else running.delete(instance);
    }
  }
}
