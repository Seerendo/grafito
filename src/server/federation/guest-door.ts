import type { Sql } from "@/lib/db";
import { isLightHub } from "../../domain/federation/light.ts";
import { federationMode } from "../../domain/federation/mode.ts";
import { within } from "./body.ts";
import { readIdentity } from "./identity.ts";
import { limiter } from "./limiter.ts";
import { type PassKind, readSearchPass, searchHomes } from "./search.ts";

/**
 * What a browser at another instance may ask here for its person, with a pass that their instance
 * signed: a search (search-door.ts), what is new (news-door.ts), or their calendars
 * (calendar-door.ts). It opens no session and takes no cookie. What is asked is not written down, not even in an error.
 */

type Who = NonNullable<Awaited<ReturnType<typeof readSearchPass>>>;
export type DoorParts = {
  /** How many of that name this minute among all the copies of the app; null, without Redis. */
  count(name: string): Promise<number | null>;
  dir?: string;
};
type Answer = object | "refused" | "unavailable";

export function guestDoor<Question, Parts extends DoorParts>(
  kind: PassKind,
  options: {
    /** Before looking at anything, for each address. An institution may have one for all its people. */
    perAddress: number;
    perPerson: number;
    /** At once. */
    instanceHeld: number;
    personHeld?: number;
    bytes: number;
    read(body: unknown): Question | undefined;
    answer(
      ask: {
        sql: Sql;
        who: Who;
        question: Question;
        signal: AbortSignal;
        /** Whether the pass, and what lets them in, are still good. */
        still(): Promise<boolean>;
      },
      parts: Parts,
    ): Promise<Answer>;
  },
) {
  const address = limiter(options.perAddress);
  const person = limiter(options.perPerson);
  const running = new Map<string, number>();
  const step = (name: string, by: number) => {
    const now = (running.get(name) ?? 0) + by;
    if (now) running.set(name, now);
    else running.delete(name);
  };

  return async (
    request: Request,
    from: string,
    getSql: () => Promise<Sql>,
    parts: Parts,
  ): Promise<Response> => {
    const headers = new Headers({ "cache-control": "no-store", vary: "Origin" });
    const say = (status: number, body: object | null) => {
      if (body) headers.set("content-type", "application/json");
      return new Response(body && JSON.stringify(body), { status, headers });
    };
    if (federationMode(process.env.FEDERATION_MODE) === "standalone" || isLightHub(process.env))
      return say(404, { error: "not_found" });
    if (!address(from)) return say(429, { error: "busy" });
    const held: string[] = [];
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
      const token = /^Bearer ([\w.-]{1,2000})$/.exec(
        request.headers.get("authorization") ?? "",
      )?.[1];
      const text = await within(request, options.bytes);
      const self = await readIdentity(sql, parts.dir);
      const look = async (now: typeof homes) =>
        token && self ? readSearchPass(sql, self, now, token, Date.now(), kind) : null;
      const who = await look(homes);
      if (!who) return say(403, { error: "refused" });
      let asked: unknown;
      try {
        asked = JSON.parse(text ?? "");
      } catch {
        asked = null;
      }
      const question = options.read(asked);
      if (question === undefined) return say(400, { error: "invalid" });
      const here = person(who.guestId);
      const everywhere = await parts.count(`${kind}:${who.guestId}`).catch(() => null);
      if (!here || (everywhere ?? 0) > options.perPerson) return say(429, { error: "busy" });
      if (
        (running.get(who.instanceId) ?? 0) >= options.instanceHeld ||
        (running.get(who.guestId) ?? 0) >= (options.personHeld ?? options.instanceHeld)
      )
        return say(429, { error: "busy" });
      held.push(who.instanceId, who.guestId);
      for (const name of held) step(name, 1);
      const answer = await options.answer(
        {
          sql,
          who,
          question,
          signal: request.signal,
          still: async () => (await look(await searchHomes(sql, origin)))?.userId === who.userId,
        },
        parts,
      );
      if (answer === "refused") return say(403, { error: "refused" });
      if (answer === "unavailable") return say(503, { error: "unavailable" });
      return say(200, answer);
    } catch (error) {
      // Its name and no more: the text of an error may carry what was asked.
      console.error(`[federation] ${kind}`, error instanceof Error ? error.name : "error");
      return say(503, { error: "unavailable" });
    } finally {
      for (const name of held) step(name, -1);
    }
  };
}
