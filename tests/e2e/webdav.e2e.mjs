/**
 * WebDAV answers against the local test stack (project grafito-e2e), through the gateway, as a
 * file manager (GNOME Files, Finder) talks to it. Each run creates a fresh "e2edav-" member. Not
 * part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/webdav.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";

const base = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:18080").replace(/\/+$/, "");
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito";
const PASSWORD = "Prueba-WebDAV-2026";
const stamp = Date.now();
const login = `e2edav-${stamp}`;

async function query(text, values = []) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

function dav(method, path, { body, headers = {} } = {}) {
  return fetch(`${base}/dav/Personal/${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`${login}:${PASSWORD}`).toString("base64")}`,
      ...headers,
    },
    ...(body === undefined ? {} : { body }),
  });
}

/** A 204 is empty, without content-type, and never the 500 the Response constructor caused. */
async function noContent(response, label) {
  assert.equal(
    response.status,
    204,
    `${label}: ${response.status} ${await response.clone().text()}`,
  );
  assert.equal(await response.text(), "", `${label}: no body`);
  assert.equal(response.headers.get("content-type"), null, `${label}: no content-type`);
}

describe("WebDAV", () => {
  let userId;

  before(async () => {
    userId = `e2edav-${randomUUID()}`;
    await query(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values ($1, $2, $3, false, now(), now())`,
      [userId, login, `${login}@grafito.app`],
    );
    await query(
      `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
       values ($1, $2, 'credential', $2, $3, now(), now())`,
      [randomUUID(), userId, await hashPassword(PASSWORD)],
    );
    await query(
      `insert into app_user_role (user_id, role_id, login_name) values ($1, 'miembro', $2)`,
      [userId, login],
    );
  });

  test("overwriting, moving onto itself, unlocking and deleting answer 204 with no body", async () => {
    const note = `Nota ${stamp}.md`;
    const created = await dav("PUT", encodeURIComponent(note), { body: "# Primera\n" });
    assert.equal(created.status, 201, await created.text());
    // Overwriting an existing note (GNOME Files' copy over a file).
    await noContent(
      await dav("PUT", encodeURIComponent(note), { body: "# Segunda\n" }),
      "PUT over a note",
    );
    const read = await dav("GET", encodeURIComponent(note));
    assert.equal(read.status, 200);
    assert.match(await read.text(), /Segunda/);
    // The same for a file that is not a note.
    const file = `datos-${stamp}.txt`;
    const first = await dav("PUT", file, { body: "uno" });
    assert.equal(first.status, 201, await first.text());
    await noContent(await dav("PUT", file, { body: "dos" }), "PUT over a file");
    assert.equal(await (await dav("GET", file)).text(), "dos");
    // MOVE onto the same place.
    await noContent(
      await dav("MOVE", file, {
        headers: { destination: `${base}/dav/Personal/${file}`, overwrite: "T" },
      }),
      "MOVE onto itself",
    );
    // LOCK, then UNLOCK with its token.
    const locked = await dav("LOCK", file, {
      body: `<?xml version="1.0"?><d:lockinfo xmlns:d="DAV:"><d:lockscope><d:exclusive/></d:lockscope><d:locktype><d:write/></d:locktype></d:lockinfo>`,
      headers: { "content-type": "application/xml", timeout: "Second-60" },
    });
    assert.equal(locked.status, 200, await locked.clone().text());
    const token = locked.headers.get("lock-token");
    assert.ok(token, "a lock token");
    await noContent(await dav("UNLOCK", file, { headers: { "lock-token": token } }), "UNLOCK");
    // DELETE: the note goes to the trash.
    await noContent(await dav("DELETE", encodeURIComponent(note)), "DELETE a note");
    await noContent(await dav("DELETE", file), "DELETE a file");
    assert.equal((await dav("GET", encodeURIComponent(note))).status, 404);
  });

  test("a new name that only changes capitals renames, and deletes nothing", async () => {
    const to = (path) => ({ destination: `${base}/dav/Personal/${path}`, overwrite: "T" });
    const lower = `caps-${stamp}`;
    const upper = `CAPS-${stamp}`;
    assert.equal((await dav("PUT", `${lower}.txt`, { body: "texto" })).status, 201);
    assert.equal((await dav("PUT", `${lower}.md`, { body: "nota" })).status, 201);
    assert.equal((await dav("MKCOL", lower)).status, 201);
    for (const [from, name] of [
      [`${lower}.txt`, `${upper}.txt`],
      [`${lower}.md`, `${upper}.md`],
      [`${lower}/`, `${upper}/`],
    ]) {
      const moved = await dav("MOVE", from, { headers: to(name) });
      assert.equal(moved.status, 201, `${from}: ${await moved.text()}`);
    }
    assert.equal(await (await dav("GET", `${upper}.txt`)).text(), "texto");
    assert.equal(await (await dav("GET", `${upper}.md`)).text(), "nota");
    const listed = await (await dav("PROPFIND", "", { headers: { depth: "1" } })).text();
    for (const name of [`${upper}.txt`, `${upper}.md`, upper])
      assert.ok(listed.includes(`<d:displayname>${name}</d:displayname>`), name);
  });

  test("a move that is refused for its title leaves what was there", async () => {
    const taken = `Ocupado ${stamp}`;
    const path = encodeURIComponent(taken);
    assert.equal((await dav("PUT", path, { body: "archivo sin extensión" })).status, 201);
    assert.equal((await dav("PUT", `${path}.md`, { body: "nota" })).status, 201);
    assert.equal((await dav("PUT", `mueve-${stamp}.md`, { body: "otra" })).status, 201);
    const moved = await dav("MOVE", `mueve-${stamp}.md`, {
      headers: { destination: `${base}/dav/Personal/${path}`, overwrite: "T" },
    });
    assert.equal(moved.status, 409, await moved.text());
    assert.equal(await (await dav("GET", path)).text(), "archivo sin extensión");
  });

  test("a file the antivirus could not read whole is refused, not taken as clean", async () => {
    const { storedZip } = await import("../../src/domain/vault/office-blank.ts");
    // clamd stops after 10,000 files inside an archive.
    const many = Array.from({ length: 10_500 }, (_, n) => [`${n}.txt`, new Uint8Array([n % 256])]);
    const response = await dav("PUT", `Muchos ${stamp}.zip`, { body: storedZip(many) });
    assert.equal(response.status, 413, await response.text());
    assert.equal((await dav("GET", `Muchos ${stamp}.zip`)).status, 404);
    const small = await dav("PUT", `Pocos ${stamp}.zip`, {
      body: storedZip([["a.txt", new Uint8Array([1])]]),
    });
    assert.equal(small.status, 201, await small.text());
  });
});
