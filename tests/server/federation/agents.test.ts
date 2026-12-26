import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENT_KEY_PREFIX } from "../../../src/domain/federation/agents.ts";
import { agentDoor, type AgentParts } from "../../../src/server/federation/agent-door.ts";
import {
  agentKeys,
  agentsFor,
  makeAgentKey,
  readAgentKey,
  revokeAgentKey,
} from "../../../src/server/federation/agents.ts";
import { turnPeople } from "../../../src/server/federation/peers.ts";
import { decideGuest, peopleState, stopTravel } from "../../../src/server/federation/visits.ts";
import { actor, effects } from "./bench.ts";
import {
  accept,
  comes,
  journey,
  pair,
  peerOf,
  person,
  type Place,
  told,
  visit,
} from "./people-bench.ts";

/** The key of an assistant of another instance, its refusals and its door, without screens. */

process.env.FEDERATION_MODE = "node";
const ON = { incoming: true, approval: false, agents: true };
const DAY = 86_400_000;

const parts: AgentParts = {
  answer: async (_, who, body) => ({ who: who.userId, body }),
  count: async () => null,
};
async function call(
  host: Place,
  key: string,
  {
    method = "POST",
    body = "{}",
    headers = {},
    rest = {},
    address = crypto.randomUUID(),
  }: {
    method?: string;
    body?: string;
    headers?: Record<string, string>;
    rest?: Partial<AgentParts>;
    address?: string;
  } = {},
) {
  const request = new Request(`${host.url}/api/federation/mcp`, {
    method,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers },
    ...(method === "POST" ? { body } : {}),
  });
  const answer = await agentDoor(request, address, async () => host.at.sql, { ...parts, ...rest });
  const text = await answer.text();
  return { status: answer.status, headers: answer.headers, body: text ? JSON.parse(text) : null };
}
/** Somebody of A who is at B, where the assistants are allowed. */
async function ready(name: string) {
  const { home, host } = await pair(name, { agents: true });
  const who = await person(home);
  const userId = await visit(home, host, who);
  const make = async (days = 7) => {
    const made = await makeAgentKey(host.at.sql, userId, { name: "Mi asistente", days });
    assert.ok(made.ok, JSON.stringify(made));
    // So that what is ended now is not of the same second.
    await host.at
      .sql`update federation_agent_key set created_at = created_at - interval '5 seconds'`;
    return made.key;
  };
  return { home, host, who, userId, make };
}

test("apagado nadie crea una clave, y al apagarlo se acaban las que había", async () => {
  const { home, host } = await pair("ga");
  const who = await person(home);
  const userId = await visit(home, host, who);
  assert.equal(await agentsFor(host.at.sql, userId), false);
  assert.equal((await makeAgentKey(host.at.sql, userId, { name: "x", days: 7 })).ok, false);

  await accept(host, home, ON);
  assert.equal(await agentsFor(host.at.sql, userId), true);
  const made = await makeAgentKey(host.at.sql, userId, { name: "x", days: 7 });
  assert.ok(made.ok && made.key.startsWith(AGENT_KEY_PREFIX));
  assert.equal((await call(host, made.key)).body.who, userId);
  const [kept] = await host.at.sql<Record<string, unknown>>`select * from federation_agent_key`;
  assert.ok(!JSON.stringify(kept).includes(made.key), "only its hash");
  assert.deepEqual(
    [(await peerOf(host, home))!.agents, (await peerOf(host, home))!.keys],
    [true, 1],
  );

  await accept(host, home, { ...ON, agents: false });
  assert.equal((await call(host, made.key)).status, 401);
  await accept(host, home, ON);
  assert.equal((await call(host, made.key)).status, 401, "those of before do not come back");
  // Without letting its people in there is nothing to allow.
  await accept(host, home, { ...ON, incoming: false });
  assert.equal((await peerOf(host, home))!.agents, false);
});

test("alguien de aquí no tiene estas claves", async () => {
  const { home, host } = await pair("gb", { agents: true });
  const local = await person(host);
  assert.equal(await agentsFor(host.at.sql, local.id), false);
  assert.equal((await makeAgentKey(host.at.sql, local.id, { name: "x", days: 7 })).ok, false);
  assert.equal(await agentsFor(home.at.sql, local.id), false);
});

test("cada clave que no vale tiene la misma respuesta", async () => {
  const { host, make } = await ready("gc");
  const key = await make();
  assert.equal((await call(host, key)).status, 200);
  const said = [];
  for (const [bad, headers] of [
    ["", {}],
    ["gfa_nothing", {}],
    [`${key.slice(0, -1)}${key.endsWith("A") ? "B" : "A"}`, {}],
    [key.replace(AGENT_KEY_PREFIX, "gft_"), {}],
    [key, { origin: host.url }],
    [key, { origin: "null" }],
  ] as [string, Record<string, string>][]) {
    const answer = await call(host, bad, { headers });
    said.push([answer.status, JSON.stringify(answer.body), answer.headers.get("cache-control")]);
  }
  for (const one of said) assert.deepEqual(one, [401, '{"error":"refused"}', "no-store"]);
});

test("se para al terminar, al revocarla y sin visitas, y sigue al volver", async () => {
  const { home, host, who, userId, make } = await ready("gd");
  const { sql } = host.at;
  const key = await make(30);
  const good = async (days: number) =>
    (await readAgentKey(sql, key, Date.now() + days * DAY)) !== null;
  // The Hub goes on presenting them all that time.
  await sql`update federation_peer set renewed_at = now() + interval '8 days'`;
  assert.deepEqual([await good(0), await good(6.9), await good(7.1)], [true, true, false]);
  await sql`update federation_guest set token_at = token_at - ${8 * 86_400}::bigint`;
  assert.equal(await good(0), false, "eight days without coming");
  await comes(host, await journey(home, host, who));
  assert.equal(await good(0), true, "and here again");
  await sql`update federation_peer set renewed_at = now() - interval '25 hours'`;
  assert.equal(await good(0), false, "a day without the Hub");
  await sql`update federation_peer set renewed_at = now()`;

  const [shown] = await agentKeys(sql, userId);
  await revokeAgentKey(sql, "somebody-else", shown!.id);
  assert.equal(await good(0), true, "only its owner revokes it");
  await revokeAgentKey(sql, userId, shown!.id);
  assert.equal(await good(0), false);
  const short = await make(1);
  assert.ok(await readAgentKey(sql, short, Date.now() + 0.9 * DAY));
  assert.equal(await readAgentKey(sql, short, Date.now() + 1.1 * DAY), null);
  const seen = await sql`select 1 from federation_event where operation like 'agents.%'`;
  assert.equal(seen.length, 3);
});

test("lo que se cierra vale para una clave de antes", async () => {
  const { home, host, who, userId, make } = await ready("ge");
  const { sql } = host.at;
  let key = await make();
  const status = async () => (await call(host, key)).status;
  await accept(host, home, { ...ON, secondFactor: true });
  assert.equal(await status(), 401, "without the second factor");
  await comes(host, await journey(home, host, { ...who, secondFactor: true }));
  assert.equal(await status(), 200, "the last visit had it");
  await accept(host, home, ON);

  const [guest] = await sql<{ id: string }>`select id from federation_guest`;
  await decideGuest(sql, actor, guest!.id, "closed", effects);
  assert.equal(await status(), 401, "closed");
  await decideGuest(sql, actor, guest!.id, "admitted", effects);
  assert.equal(await status(), 401, "admitted again, with another key");
  await visit(home, host, who);
  key = await make();
  assert.equal(await status(), 200);

  await stopTravel(home.at.sql, who.id, host.id);
  await told(home);
  await told(host);
  assert.equal(await status(), 401, "their instance ended it");
  assert.equal((await peopleState(sql)).guests.length, 1);
  assert.equal(userId.length > 0, true);
});

test("sin dejar entrar a otras instancias no hay puerta", async () => {
  const { host, make } = await ready("gf");
  const key = await make();
  await turnPeople(host.at.sql, actor, false, effects);
  assert.equal((await call(host, key)).status, 404);
  for (const env of [
    { FEDERATION_MODE: "" },
    { FEDERATION_MODE: "hub", FEDERATION_HUB_PROFILE: "light" },
  ]) {
    Object.assign(process.env, env);
    assert.equal((await call(host, key)).status, 404);
  }
  process.env.FEDERATION_MODE = "node";
  delete process.env.FEDERATION_HUB_PROFILE;
});

test("cinco claves para cada persona, y las que terminaron no cuentan", async () => {
  const { host, userId, make } = await ready("gg");
  const { sql } = host.at;
  for (let index = 0; index < 5; index += 1) await make();
  const sixth = await makeAgentKey(sql, userId, { name: "x", days: 7 });
  assert.equal(sixth.ok, false);
  await sql`update federation_agent_key set expires_at = now() - interval '1 minute'
    where id = (select id from federation_agent_key limit 1)`;
  assert.equal((await agentKeys(sql, userId)).length, 4);
  await make();
  // Nor can the database hold one that lasts longer.
  await assert.rejects(
    async () => sql`update federation_agent_key set expires_at = now() + interval '40 days'`,
    /agent_key_ends/,
  );
});

test("los límites, y lo que no se entiende", async () => {
  const { host, make } = await ready("gh");
  const key = await make();
  assert.equal((await call(host, key, { method: "GET" })).status, 405);
  assert.equal((await call(host, key, { body: "x" })).status, 400);
  assert.equal((await call(host, key, { body: "[{}]" })).status, 400);
  assert.equal((await call(host, key, { body: "x".repeat(70_000) })).status, 413);
  assert.equal((await call(host, key, { rest: { answer: async () => null } })).status, 202);
  assert.equal((await call(host, key, { rest: { count: async () => 61 } })).status, 429);
  const said: unknown[] = [];
  const { error } = console;
  console.error = (...text: unknown[]) => said.push(text);
  const breaks = {
    answer: async () => {
      throw new Error("palabrasecreta");
    },
  };
  assert.equal((await call(host, key, { rest: breaks })).status, 503);
  console.error = error;
  assert.ok(said.length === 1 && !JSON.stringify(said).includes("palabrasecreta"));

  // Four at once; the fifth waits for its turn.
  let most = 0;
  let now = 0;
  const slow = {
    answer: async () => {
      most = Math.max(most, (now += 1));
      await new Promise((resolve) => setTimeout(resolve, 100));
      now -= 1;
      return {};
    },
  };
  const all = await Promise.all(Array.from({ length: 9 }, () => call(host, key, { rest: slow })));
  assert.deepEqual([most, all.filter((one) => one.status === 200).length], [4, 9]);

  const statuses = [];
  for (let index = 0; index < 60; index += 1) statuses.push((await call(host, key)).status);
  assert.ok(statuses.includes(200) && statuses.at(-1) === 429);
  const bad = [];
  for (let index = 0; index < 31; index += 1)
    bad.push((await call(host, "gfa_no", { address: "one" })).status);
  assert.deepEqual([bad[29], bad[30]], [401, 429]);
});
