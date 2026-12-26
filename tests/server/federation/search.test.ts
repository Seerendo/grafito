import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ANSWER_BYTES,
  answerOf,
  answerSchema,
  RESULTS,
} from "../../../src/domain/federation/search.ts";
import { readIdentity } from "../../../src/server/federation/identity.ts";
import {
  giveSearchPass,
  searchAddress,
  searchPlaces,
} from "../../../src/server/federation/search.ts";
import { searchDoor, type SearchParts } from "../../../src/server/federation/search-door.ts";
import { signStatement } from "../../../src/server/federation/signing.ts";
import { decideGuest, stopTravel } from "../../../src/server/federation/visits.ts";
import { actor, effects, readable } from "./bench.ts";
import { accept, comes, journey, pair, person, type Place, told, visit } from "./people-bench.ts";

/** Searching at another instance: the pass, its refusals and its door, without screens. */

process.env.FEDERATION_MODE = "node";

const self = async (place: Place) => (await readIdentity(place.at.sql, place.at.dir)) as never;
const pass = async (
  home: Place,
  host: Place,
  who: { id: string; login: string; secondFactor: boolean },
  now?: number,
) => giveSearchPass(home.at.sql, await self(home), who, host.id, now);
const good = async (...args: Parameters<typeof pass>) => {
  const given = await pass(...args);
  assert.ok(given.ok, JSON.stringify(given));
  return given.pass;
};

const asked: { userId: string; q: string }[] = [];
const hit = (id: string) => ({
  id,
  shareId: "s-1",
  title: `Título ${id}`,
  kind: "markdown" as const,
  passages: [{ before: "un ", match: "plano", after: " de obra" }],
  more: 0,
});
const parts: SearchParts = {
  search: async (_, userId, q) => {
    asked.push({ userId, q });
    return { hits: [hit("d-1")], partial: false };
  },
  count: async () => null,
};
async function search(
  home: Place,
  host: Place,
  token: string,
  {
    q = "plano",
    origin = home.url,
    method = "POST",
    rest = {},
    body,
  }: {
    q?: string;
    origin?: string;
    method?: string;
    rest?: Partial<SearchParts>;
    body?: string;
  } = {},
) {
  const request = new Request(`${host.url}/api/federation/search`, {
    method,
    headers: { origin, authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(method === "POST" ? { body: body ?? JSON.stringify({ q }) } : {}),
  });
  const answer = await searchDoor(request, crypto.randomUUID(), async () => host.at.sql, {
    ...parts,
    dir: host.at.dir,
    ...rest,
  });
  const text = await answer.text();
  return { status: answer.status, headers: answer.headers, body: text ? JSON.parse(text) : null };
}
const events = async (place: Place, operation: string) =>
  place.at.sql<
    Record<string, unknown>
  >`select * from federation_event where operation = ${operation}`;

test("quien ya estuvo allí busca desde su instancia, y se le encuentra por su cuenta", async () => {
  const { home, host } = await pair("sa");
  const who = await person(home);
  assert.deepEqual(await searchPlaces(home.at.sql, who.id), []);
  assert.equal((await pass(home, host, who)).ok, false, "never went there");
  const userId = await visit(home, host, who);
  const [place] = await searchPlaces(home.at.sql, who.id);
  assert.deepEqual([place!.id, place!.url], [host.id, host.url]);
  assert.equal(await searchAddress(home.at.sql, host.id), host.url);
  assert.equal(await searchAddress(host.at.sql, home.id), null, "nobody of B goes to A");

  const token = await good(home, host, who);
  asked.length = 0;
  const first = await search(home, host, token);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("access-control-allow-origin"), home.url);
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.equal(first.headers.get("access-control-allow-credentials"), null);
  assert.equal(answerSchema.parse(first.body).hits[0]!.doc, "d-1");
  assert.equal((await search(home, host, token, { q: "palabrasecreta" })).status, 200);
  assert.deepEqual(
    asked.map((one) => one.userId),
    [userId, userId],
  );

  // One line for the pass at each side, and nothing of the words.
  assert.equal((await events(home, "search.pass")).length, 1);
  const heard = await events(host, "search.answer");
  assert.equal(heard.length, 1);
  assert.ok(!JSON.stringify(heard).includes("palabrasecreta"));
});

test("cada pase falso o de otro uso tiene la misma respuesta", async () => {
  const { home, host } = await pair("sb");
  const { home: other } = await pair("sc");
  const who = await person(home);
  await visit(home, host, who);
  const now = Date.now();
  const token = await good(home, host, who);
  const seconds = Math.floor(now / 1000);
  const [subject] = await home.at.sql<{ sub: string }>`select sub from federation_subject`;
  const claims = {
    iss: home.id,
    aud: host.id,
    sub: subject!.sub,
    jti: crypto.randomUUID(),
    iat: seconds,
    exp: seconds + 300,
    amr: [],
  };
  const key = ((await self(home)) as { key: never }).key;
  const signed = (change: object, kind: "search" | "person" = "search", by = key) =>
    signStatement(by, kind, JSON.stringify({ ...claims, ...change }));
  assert.equal((await search(home, host, await signed({}))).status, 200, "these are good claims");
  const bad: Record<string, string> = {
    nothing: "",
    broken: `${token.slice(0, -4)}AAAA`,
    "another key": await signed({}, "search", ((await self(other)) as { key: never }).key),
    "another type": await signed({}, "person"),
    "of the sign-in": (await journey(home, host, who)).token,
    "another host": await signed({ aud: other.id }),
    "another home": await signed({ iss: other.id }),
    "somebody unknown": await signed({ sub: crypto.randomUUID() }),
    over: await good(home, host, who, now - 6 * 60_000),
    "not yet": await signed({ iat: seconds + 120, exp: seconds + 300 }),
    "too long": await signed({ exp: seconds + 3600 }),
  };
  asked.length = 0;
  for (const [name, one] of Object.entries(bad)) {
    const answer = await search(home, host, one);
    assert.deepEqual([answer.status, answer.body], [403, { error: "refused" }], name);
  }
  assert.equal(asked.length, 0);
  // And a pass does not sign anybody in.
  const going = await journey(home, host, who);
  assert.equal((await comes(host, { ...going, token })).state, "refused");
});

test("solo una página de esa instancia puede leer la respuesta", async () => {
  const { home, host } = await pair("sd");
  const who = await person(home);
  await visit(home, host, who);
  const token = await good(home, host, who);
  for (const origin of ["https://evil.test", "", "null", `${home.url}.evil.test`]) {
    const answer = await search(home, host, token, { origin });
    assert.equal(answer.status, 403, origin);
    assert.equal(answer.headers.get("access-control-allow-origin"), null);
  }
  const before = await search(home, host, "", { method: "OPTIONS" });
  assert.equal(before.status, 204);
  assert.equal(before.headers.get("access-control-allow-headers"), "authorization, content-type");
  assert.equal(
    (await search(home, host, "", { method: "OPTIONS", origin: "https://evil.test" })).status,
    403,
  );
});

test("lo que se cierra después vale para un pase de antes", async () => {
  const { home, host } = await pair("se");
  const who = await person(home);
  const userId = await visit(home, host, who);
  const token = await good(home, host, who);
  const status = async () => (await search(home, host, token)).status;
  assert.equal(await status(), 200);
  const [guest] = await host.at.sql<{ id: string }>`
    select id from federation_guest where user_id = ${userId}
  `;
  await decideGuest(host.at.sql, actor, guest!.id, "closed", effects);
  assert.equal(await status(), 403, "closed");
  await decideGuest(host.at.sql, actor, guest!.id, "admitted", effects);
  assert.equal(await status(), 200);
  await accept(host, home, { incoming: true, approval: false, secondFactor: true });
  assert.equal(await status(), 403, "without the second factor");
  assert.equal(
    (await search(home, host, await good(home, host, { ...who, secondFactor: true }))).status,
    200,
  );
  await accept(host, home, { incoming: false });
  assert.equal(await status(), 403, "nobody of A comes in");
  await accept(host, home, { incoming: true, approval: false });
  assert.equal(await status(), 200);
  // The person ends it at home, and their instance says so.
  await stopTravel(home.at.sql, who.id, host.id);
  assert.equal((await pass(home, host, who)).ok, false);
  assert.deepEqual(await searchPlaces(home.at.sql, who.id), []);
  await told(home);
  await told(host);
  assert.equal(await status(), 403, "the letter arrived");
});

test("los límites, y lo que no se entiende", async () => {
  const { home, host } = await pair("sf");
  const who = await person(home);
  await visit(home, host, who);
  const token = await good(home, host, who);
  assert.equal((await search(home, host, token, { q: "a" })).status, 400);
  assert.equal((await search(home, host, token, { q: "a".repeat(81) })).status, 400);
  assert.equal((await search(home, host, token, { body: "x".repeat(5000) })).status, 400);
  const search503 = { search: async () => "unavailable" as const };
  assert.equal((await search(home, host, token, { rest: search503 })).status, 503);
  const breaks = {
    search: async () => {
      throw new Error("palabrasecreta");
    },
  };
  const said: unknown[] = [];
  const { error } = console;
  console.error = (...text: unknown[]) => said.push(text);
  assert.equal((await search(home, host, token, { rest: breaks })).status, 503);
  console.error = error;
  assert.ok(!JSON.stringify(said).includes("palabrasecreta"));

  // Four at once for an instance.
  let go = () => {};
  const held = new Promise<void>((resolve) => (go = resolve));
  const slow = { search: async () => (await held, { hits: [], partial: false }) };
  const four = Array.from({ length: 4 }, () => search(home, host, token, { rest: slow }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await search(home, host, token)).status, 429);
  go();
  assert.deepEqual(
    (await Promise.all(four)).map((one) => one.status),
    [200, 200, 200, 200],
  );
  assert.equal((await search(home, host, token)).status, 200, "and then there is room");
  // Thirty a minute for a person, here or among all the copies.
  assert.equal((await search(home, host, token, { rest: { count: async () => 31 } })).status, 429);
  const all = [];
  for (let index = 0; index < 30; index += 1) all.push((await search(home, host, token)).status);
  assert.equal(all.at(-1), 429);
});

test("sin federación no hay puerta, ni en un Hub ligero", async () => {
  const { home, host } = await pair("sg");
  for (const env of [
    { FEDERATION_MODE: "" },
    { FEDERATION_MODE: "hub", FEDERATION_HUB_PROFILE: "light" },
  ]) {
    Object.assign(process.env, env);
    assert.equal((await search(home, host, "x")).status, 404);
  }
  process.env.FEDERATION_MODE = "node";
  delete process.env.FEDERATION_HUB_PROFILE;
});

test("un resultado se abre al entrar, si es de esa persona", async () => {
  const { home, host } = await pair("sh");
  const who = await person(home);
  const userId = await visit(home, host, who);
  const item = { share: "s-1", doc: "d-1" };
  const go = async () =>
    (await comes(host, await journey(home, host, who, undefined, { item }))) as { open?: unknown };
  assert.equal((await go()).open, null);
  readable.add(`${userId}/s-1/d-1`);
  assert.deepEqual((await go()).open, { share: "s-1", doc: "d-1" });
});

test("la respuesta cabe siempre en lo que el otro lado acepta", () => {
  const long = 'ñ"'.repeat(400);
  const many = Array.from({ length: 60 }, (_, index) => ({
    ...hit(`d-${index}`),
    title: long,
    passages: Array.from({ length: 9 }, () => ({ before: long, match: long, after: long })),
  }));
  const answer = answerSchema.parse(answerOf(many, true));
  assert.ok(answer.hits.length > 0 && answer.hits.length <= RESULTS);
  assert.ok(new TextEncoder().encode(JSON.stringify(answer)).length <= ANSWER_BYTES);
  assert.equal(answer.hits[0]!.more, 6);
});
