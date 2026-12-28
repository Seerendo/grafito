import assert from "node:assert/strict";
import { test } from "node:test";
import { readIdentity } from "../../../src/server/federation/identity.ts";
import {
  giveSearchPass,
  type PassKind,
  workPlaces,
} from "../../../src/server/federation/search.ts";
import { workDoor, type WorkParts } from "../../../src/server/federation/work-door.ts";
import { pair, person, type Place, told, visit, type Who } from "./people-bench.ts";

/** Packages cited between instances, without screens: who asks, and with which pass. */

process.env.FEDERATION_MODE = "node";

const one = {
  asked: "ABC-0042",
  projectId: "p",
  id: "w",
  ref: "ABC-0042",
  title: "Validar",
  state: "Nuevo",
  closed: false,
  due: null,
};

async function passOf(home: Place, host: Place, who: Who, kind: PassKind = "work") {
  const self = await readIdentity(home.at.sql, home.at.dir);
  assert.equal(self?.state, "ready");
  return giveSearchPass(
    home.at.sql,
    self as Extract<typeof self, { state: "ready" }>,
    who,
    host.id,
    Date.now(),
    kind,
  );
}

async function ask(home: Place, host: Place, token: string, body: unknown, origin = home.url) {
  const heard: string[] = [];
  const packages: WorkParts["packages"] = async (_sql, userId, names) => {
    heard.push(userId, ...names);
    return [one];
  };
  const answer = await workDoor(
    new Request(`${host.url}/api/federation/work`, {
      method: "POST",
      headers: { origin, authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
    crypto.randomUUID(),
    async () => host.at.sql,
    { packages, count: async () => null, dir: host.at.dir },
  );
  return { status: answer.status, body: JSON.parse(await answer.text()), heard };
}

/** Two that know each other, and the second has the projects on. */
async function withProjects(name: string) {
  const { home, host } = await pair(name);
  const says = async () =>
    (await home.at.sql`select projects from federation_peer where instance_id = ${host.id}`)[0];
  assert.deepEqual(await says(), { projects: false }, "it has them off");
  await host.at.sql`update app_plugin set enabled = true where id = 'proyectos'`;
  for (const place of [host, home]) await told(place);
  assert.deepEqual(await says(), { projects: true });
  return { home, host };
}

test("a browser asks for its person, with a pass that only serves for this", async () => {
  const { home, host } = await withProjects("cw");
  const who = await person(home);
  assert.deepEqual(await workPlaces(home.at.sql, who.id), []);
  assert.equal((await passOf(home, host, who)).ok, false, "who has never been there");
  const userId = await visit(home, host, who);
  assert.deepEqual(
    (await workPlaces(home.at.sql, who.id)).map((place) => place.id),
    [host.id],
  );
  const given = await passOf(home, host, who);
  assert.ok(given.ok);
  const body = { packages: ["ABC-0042"] };
  const said = await ask(home, host, given.pass, body);
  assert.equal(said.status, 200);
  assert.deepEqual(said.body, { packages: [one] });
  assert.deepEqual(said.heard, [userId, "ABC-0042"]);

  const search = await passOf(home, host, who, "search");
  assert.ok(search.ok);
  assert.equal((await ask(home, host, search.pass, body)).status, 403);
  assert.equal((await ask(home, host, given.pass, body, "https://evil.test")).status, 403);
  assert.equal((await ask(home, host, given.pass, { packages: [] })).status, 400);
  await host.at.sql`update federation_guest set state = 'closed'`;
  assert.equal((await ask(home, host, given.pass, body)).status, 403);
});

test("an instance that says nothing of its projects is not asked", async () => {
  const { home, host } = await withProjects("cx");
  const who = await person(home);
  await visit(home, host, who);
  await home.at.sql`update federation_peer set projects = false`;
  assert.deepEqual(await workPlaces(home.at.sql, who.id), []);
  assert.equal((await passOf(home, host, who)).ok, false);
  assert.equal((await passOf(home, host, who, "search")).ok, true);
});
