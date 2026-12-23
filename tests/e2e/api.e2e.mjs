/**
 * The REST API (/api/v1, uploads and the .zip of a portfolio) against the local test stack
 * (project grafito-e2e), as a program would use it: everything README documents, what another
 * person's token or a smaller role gets, and requests that make no sense. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/api.e2e.mjs
 *
 * Each run creates fresh "e2eapi" members and one role.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { base, member, query, until } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);

async function tokenOf(who) {
  const token = `gft_${randomBytes(32).toString("base64url")}`;
  await query(
    `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
    [
      randomUUID(),
      who.userId,
      token.slice(0, 10),
      createHash("sha256").update(token).digest("hex"),
    ],
  );
  return token;
}

/** One call: its status and its JSON, or its bytes. */
async function call(token, method, path, body, raw = false) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined || raw ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  let data = null;
  try {
    data = JSON.parse(bytes.toString());
  } catch {
    /* Not JSON: a file, or nothing. */
  }
  return { status: response.status, data, bytes, headers: response.headers };
}

describe("REST API", () => {
  let ana;
  let luis;
  let mine;
  let theirs;
  let guest;
  const role = `e2eapi-${stamp}`;
  const v1 = (method, path, body) => call(mine, method, `/api/v1${path}`, body);
  const made = async (path, body) => {
    const answer = await v1("POST", path, body);
    assert.equal(answer.status, 201, `${path}: ${answer.bytes}`);
    return answer.data;
  };

  before(async () => {
    [ana, luis] = [await member("e2eapi-ana"), await member("e2eapi-luis")];
    const reader = await member("e2eapi-lector");
    await query(`insert into app_role (id, name) values ($1, $1)`, [role]);
    await query(
      `insert into app_role_permission (role_id, permission_key) values ($1, 'notes.read')`,
      [role],
    );
    await query(`update app_user_role set role_id = $1 where user_id = $2`, [role, reader.userId]);
    mine = await tokenOf(ana);
    theirs = await tokenOf(luis);
    guest = await tokenOf(reader);
  });
  after(async () => {
    await query(`update app_user_role set role_id = 'miembro' where role_id = $1`, [role]);
    await query(`delete from app_role where id = $1`, [role]);
  });

  test("who am I, and nothing without a token", async () => {
    const me = await v1("GET", "/me");
    assert.equal(me.status, 200);
    assert.equal(me.data.id, ana.userId);
    assert.equal(me.data.auth, "token");
    assert.ok(me.data.permissions.includes("notes.read"));
    for (const path of ["/me", "/notes", "/portfolios", "/tables"]) {
      assert.equal((await call("", "GET", `/api/v1${path}`)).status, 401, path);
      assert.equal((await call("gft_inventado", "GET", `/api/v1${path}`)).status, 401, path);
    }
  });

  test("folders: created, nested, listed, and one name once in each place", async () => {
    const { portfolio } = await made("/portfolios", { name: "Obra ñandú 🏗️" });
    const { portfolio: inner } = await made("/portfolios", {
      name: "Planos",
      parentId: portfolio.id,
    });
    const { data } = await v1("GET", "/portfolios");
    assert.ok(
      data.portfolios.some((one) => one.id === portfolio.id && one.name === "Obra ñandú 🏗️"),
    );
    assert.ok(data.portfolios.some((one) => one.id === inner.id && one.parentId === portfolio.id));
    const again = await v1("POST", "/portfolios", { name: "Planos", parentId: portfolio.id });
    assert.equal(again.status, 409, String(again.bytes));
    assert.equal(
      (await v1("POST", "/portfolios", { name: "X", parentId: "no-existe" })).status,
      404,
    );
    assert.equal((await v1("POST", "/portfolios", { name: "   " })).status, 400);
  });

  test("notes: from being created to the trash, and renaming follows the links", async () => {
    const title = `Acta ${stamp}`;
    const text = `Hola\n\n**ñ** 日本語 🎉 «comillas» <b>html</b>\r\n\tfin`;
    const { note } = await made("/notes", { title, content: text });
    const { note: linker } = await made("/notes", {
      title: `Enlaza ${stamp}`,
      content: `Ver [[${title}]].`,
    });
    const read = await v1("GET", `/notes/${note.id}`);
    assert.equal(read.data.note.content, text, "the text comes back as it went");
    await until(
      async () =>
        (await v1("GET", `/notes?q=${encodeURIComponent(title)}`)).data.notes.some(
          (one) => one.id === note.id,
        ),
      "found once indexed",
      60_000,
    );

    const renamed = await v1("PATCH", `/notes/${note.id}`, { title: `Minuta ${stamp}` });
    assert.equal(renamed.status, 200, String(renamed.bytes));
    const after = await v1("GET", `/notes/${linker.id}`);
    assert.match(after.data.note.content, new RegExp(`\\[\\[Minuta ${stamp}\\]\\]`));

    const { portfolio } = await made("/portfolios", { name: `Actas ${stamp}` });
    await v1("PATCH", `/notes/${note.id}`, { portfolioId: portfolio.id });
    const inside = await v1("GET", `/notes?portfolio=${portfolio.id}`);
    assert.deepEqual(
      inside.data.notes.map((one) => one.id),
      [note.id],
    );
    assert.ok(
      !(await v1("GET", "/notes?portfolio=root")).data.notes.some((one) => one.id === note.id),
    );

    assert.equal((await v1("DELETE", `/notes/${note.id}`)).status, 204);
    assert.equal((await v1("GET", `/notes/${note.id}`)).status, 404);
    assert.equal((await v1("DELETE", `/notes/${note.id}`)).status, 404);
    const [row] = await query(`select deleted from vault_doc where user_id = $1 and id = $2`, [
      ana.userId,
      note.id,
    ]);
    assert.equal(row?.deleted, true, "it is in the trash, not gone");
  });

  test("fifty notes at once are fifty notes", async () => {
    const { portfolio } = await made("/portfolios", { name: `Muchas ${stamp}` });
    const answers = await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        v1("POST", "/notes", { title: `Nota ${index}`, portfolioId: portfolio.id }),
      ),
    );
    assert.deepEqual([...new Set(answers.map((one) => one.status))], [201]);
    const { data } = await v1("GET", `/notes?portfolio=${portfolio.id}&limit=200`);
    assert.equal(new Set(data.notes.map((one) => one.title)).size, 50);
    const few = await v1("GET", `/notes?portfolio=${portfolio.id}&limit=7`);
    assert.equal(few.data.notes.length, 7);
  });

  test("a table with every kind of column, its rows, formulas and history", async () => {
    const { table } = await made("/tables", { title: `Gastos ${stamp}` });
    const id = table.id;
    const column = (body) => made(`/tables/${id}/fields`, body);
    await column({ name: "Concepto" });
    await column({ name: "Código", type: "identifier" });
    await column({ name: "Precio", type: "number" });
    await column({ name: "Cantidad", type: "number" });
    await column({ name: "Día", type: "date" });
    await column({ name: "Hora", type: "time" });
    await column({ name: "Estado", type: "select", choices: ["Abierto", "Cerrado"] });
    await column({ name: "Pagado", type: "checkbox" });
    await column({ name: "Total", type: "formula", formula: "{Precio} * {Cantidad}" });
    const cells = {
      Concepto: "Cemento",
      Código: "C-1",
      Precio: 12.5,
      Cantidad: 4,
      Día: "2026-02-28",
      Hora: "14:30",
      Estado: "Abierto",
      Pagado: true,
    };
    const { row } = await made(`/tables/${id}/rows`, { cells });
    const read = async (more = "") => (await v1("GET", `/tables/${id}${more}`)).data.table;
    let [first] = (await read()).rows;
    assert.deepEqual({ ...first.cells, ...cells }, first.cells, JSON.stringify(first));
    assert.equal(first.formulas.Total, 50);

    const twin = await v1("POST", `/tables/${id}/rows`, { cells: { Código: "c-1" } });
    assert.equal(twin.status, 400, "an identifier is there once, in capitals or not");
    const patched = await v1("PATCH", `/tables/${id}/rows/${row.id}`, { cells: { Cantidad: 10 } });
    assert.equal(patched.status, 200, String(patched.bytes));
    [first] = (await read()).rows;
    assert.equal(first.formulas.Total, 125);
    for (const bad of [{ Total: 3 }, { Inventada: 1 }]) {
      assert.equal((await v1("POST", `/tables/${id}/rows`, { cells: bad })).status, 400);
      assert.equal(
        (await v1("PATCH", `/tables/${id}/rows/${row.id}`, { cells: bad })).status,
        400,
        JSON.stringify(bad),
      );
    }

    // Refused as a whole: what could be written of it is not.
    const half = { Cantidad: 99, Inventada: 1 };
    assert.equal((await v1("PATCH", `/tables/${id}/rows/${row.id}`, { cells: half })).status, 400);
    assert.equal((await read()).rows[0].cells.Cantidad, 10);

    const { data } = await v1("GET", `/tables/${id}/rows/${row.id}/history`);
    assert.ok(data.history.length >= 1);
    assert.match(JSON.stringify(data.history), /10/);
    await made(`/tables/${id}/rows`, { cells: { Concepto: "Arena" } });
    assert.equal((await read("?q=arena")).rows.length, 1);
    assert.equal((await read("?limit=1")).rows.length, 1);
    assert.equal((await v1("DELETE", `/tables/${id}/rows/${row.id}`)).status, 204);
    assert.equal((await v1("DELETE", `/tables/${id}/rows/${row.id}`)).status, 404);
    assert.equal((await read()).rows.length, 1);
    assert.ok((await v1("GET", "/tables")).data.tables.some((one) => one.id === id));
  });

  test("the same identifier sent twenty times at once stays one row", async () => {
    const { table } = await made("/tables", { title: `Carrera ${stamp}` });
    await made(`/tables/${table.id}/fields`, { name: "DNI", type: "identifier" });
    const answers = await Promise.all(
      Array.from({ length: 20 }, () =>
        v1("POST", `/tables/${table.id}/rows`, { cells: { DNI: "77" } }),
      ),
    );
    const { rows } = (await v1("GET", `/tables/${table.id}`)).data.table;
    assert.equal(rows.length, 1, answers.map((one) => one.status).join());
  });

  test("a file in three steps, downloaded the same; one with a virus is refused", async () => {
    const upload = async (name, content, mime = "text/plain") => {
      const start = await call(mine, "POST", "/api/files/uploads", {
        name,
        mime,
        size: content.length,
      });
      assert.equal(start.status, 200, String(start.bytes));
      const { key, uploadId } = start.data;
      const part = await call(
        mine,
        "PUT",
        `/api/files/uploads/part?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(uploadId)}&part=1`,
        content,
        true,
      );
      assert.equal(part.status, 200, String(part.bytes));
      return call(mine, "POST", "/api/files/uploads/complete", {
        key,
        uploadId,
        parts: [{ part: 1, partNumber: 1, etag: part.data.etag }],
      });
    };
    const clean = await upload("nota.txt", Buffer.from(`contenido ${stamp}`));
    assert.equal(clean.status, 200, String(clean.bytes));
    // The standard test string of antivirus programs, in two pieces so this file is not one.
    const eicar = ["X5O!P%@AP[4\\PZX54(P^)7CC)7}$", "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"];
    const infected = await upload("eicar.com", Buffer.from(eicar.join("")));
    assert.equal(infected.status, 422, String(infected.bytes));
  });

  test("a folder as .zip carries what is inside, and only for its owner", async () => {
    const { portfolio } = await made("/portfolios", { name: `Zip ${stamp}` });
    const { portfolio: inner } = await made("/portfolios", {
      name: "Dentro",
      parentId: portfolio.id,
    });
    await made("/notes", { title: "Arriba", content: "uno", portfolioId: portfolio.id });
    await made("/notes", { title: "Abajo", content: "dos", portfolioId: inner.id });
    const zip = await call(mine, "GET", `/api/portfolios/${portfolio.id}/download`);
    assert.equal(zip.status, 200);
    assert.equal(zip.bytes.subarray(0, 2).toString(), "PK");
    const names = zip.bytes.toString("latin1");
    assert.match(names, /Arriba\.md/);
    assert.match(names, /Dentro\/Abajo\.md/);
    const other = await call(theirs, "GET", `/api/portfolios/${portfolio.id}/download`);
    assert.ok(
      other.status >= 400 || !other.bytes.toString("latin1").includes("Arriba"),
      `another person got ${other.status}`,
    );
  });

  test("another person's token finds none of it, by any path", async () => {
    const secret = `secreto-${stamp}`;
    const { note } = await made("/notes", { title: `Privada ${stamp}`, content: secret });
    const { portfolio } = await made("/portfolios", { name: `Privado ${stamp}` });
    const { table } = await made("/tables", { title: `Privada ${stamp}` });
    await made(`/tables/${table.id}/fields`, { name: "A" });
    const { row } = await made(`/tables/${table.id}/rows`, { cells: { A: secret } });
    const tries = [
      ["GET", `/notes/${note.id}`],
      ["GET", `/notes/${note.id}/file`],
      ["PATCH", `/notes/${note.id}`, { content: "cambiado" }],
      ["DELETE", `/notes/${note.id}`],
      ["POST", `/notes`, { title: "Colada", portfolioId: portfolio.id }],
      ["POST", `/portfolios`, { name: "Colado", parentId: portfolio.id }],
      ["GET", `/tables/${table.id}`],
      ["POST", `/tables/${table.id}/rows`, { cells: { A: "x" } }],
      ["POST", `/tables/${table.id}/fields`, { name: "B" }],
      ["PATCH", `/tables/${table.id}/rows/${row.id}`, { cells: { A: "x" } }],
      ["GET", `/tables/${table.id}/rows/${row.id}/history`],
      ["DELETE", `/tables/${table.id}/rows/${row.id}`],
    ];
    for (const [method, path, body] of tries) {
      const answer = await call(theirs, method, `/api/v1${path}`, body);
      assert.equal(answer.status, 404, `${method} ${path}: ${answer.status} ${answer.bytes}`);
      assert.ok(!answer.bytes.includes(secret));
    }
    for (const path of ["/notes?limit=1000", `/notes?q=${secret}`, "/portfolios", "/tables"]) {
      const answer = await call(theirs, "GET", `/api/v1${path}`);
      assert.ok(!answer.bytes.includes(stamp) || !answer.bytes.includes("rivad"), path);
    }
    assert.equal((await v1("GET", `/notes/${note.id}`)).data.note.content, secret, "untouched");
    assert.equal((await v1("GET", `/tables/${table.id}`)).data.table.rows[0].cells.A, secret);
  });

  test("a role that only reads writes nothing", async () => {
    assert.equal((await call(guest, "GET", "/api/v1/notes")).status, 200);
    for (const [path, body] of [
      ["/notes", { title: "x" }],
      ["/portfolios", { name: "x" }],
      ["/tables", { title: "x" }],
    ])
      assert.equal((await call(guest, "POST", `/api/v1${path}`, body)).status, 403, path);
    const start = await call(guest, "POST", "/api/files/uploads", {
      name: "a.txt",
      mime: "text/plain",
      size: 3,
    });
    assert.equal(start.status, 403, String(start.bytes));
  });

  test("requests that make no sense are refused, never a server error", async () => {
    const { note } = await made("/notes", { title: "Base", content: "igual" });
    const { table } = await made("/tables", { title: "Base" });
    await made(`/tables/${table.id}/fields`, { name: "N", type: "number" });
    await made(`/tables/${table.id}/fields`, { name: "D", type: "date" });
    await made(`/tables/${table.id}/fields`, { name: "T" });
    const nul = "a\u0000b";
    const tries = [
      ["POST", "/notes", {}],
      ["POST", "/notes", []],
      ["POST", "/notes", null],
      ["POST", "/notes", { title: 5 }],
      ["POST", "/notes", { title: "x".repeat(201) }],
      ["POST", "/notes", { title: "x", portfolioId: "no-existe" }],
      ["POST", "/notes", { title: nul }],
      ["POST", "/notes", { title: "con nul", content: nul }],
      ["POST", "/portfolios", { name: nul }],
      ["POST", "/tables", { title: nul }],
      ["PATCH", `/notes/${note.id}`, { content: nul }],
      ["PATCH", `/notes/${note.id}`, { portfolioId: "no-existe" }],
      ["GET", "/notes?limit=-5"],
      ["GET", "/notes?limit=1e30"],
      ["GET", "/notes?limit=1.5"],
      ["GET", "/notes?limit=Infinity"],
      ["GET", "/notes?q=%25_%5C'%22%3B--"],
      ["GET", "/notes?q=%00"],
      ["GET", "/notes?portfolio=%00"],
      ["GET", "/notes/%00"],
      ["GET", "/tables/%00"],
      ["GET", `/tables/${table.id}?limit=-1`],
      ["GET", `/tables/${table.id}?limit=1.5`],
      ["POST", `/tables/${table.id}/rows`, { cells: { T: nul } }],
      ["POST", `/tables/${table.id}/rows`, { cells: { N: "no es un número" } }],
      ["POST", `/tables/${table.id}/rows`, { cells: { N: Number.MAX_VALUE } }],
      ["POST", `/tables/${table.id}/rows`, { cells: { D: "2026-02-31" } }],
      ["POST", `/tables/${table.id}/rows`, { cells: { T: "medio emoji \ud83c" } }],
      ["POST", `/tables/${table.id}/rows`, { cells: { T: { a: [1, { b: 2 }] } } }],
      ["POST", `/tables/${table.id}/rows`, { cells: { __proto__: 1, constructor: 2 } }],
      ["POST", `/tables/${table.id}/rows`, {}],
      ["POST", `/tables/${table.id}/fields`, { name: "F", type: "formula", formula: "{F} + (" }],
      ["POST", `/tables/${table.id}/fields`, { name: nul }],
      ["POST", `/tables/${table.id}/fields`, { name: "Z", type: "inventado" }],
      ["PATCH", `/tables/${table.id}/rows/no-existe`, { cells: { T: "x" } }],
    ];
    const broken = [];
    for (const [method, path, body] of tries) {
      const answer = await v1(method, path, body);
      if (answer.status >= 500)
        broken.push(`${method} ${path} ${JSON.stringify(body)}: ${answer.status} ${answer.bytes}`);
    }
    for (const raw of ["{", "no es json", ""]) {
      const answer = await call(mine, "POST", "/api/v1/notes", raw, true);
      if (answer.status !== 400) broken.push(`body ${raw}: ${answer.status} ${answer.bytes}`);
    }
    assert.deepEqual(broken, []);
    assert.equal((await v1("GET", `/notes/${note.id}`)).data.note.content, "ab");
    // The table still opens whatever was sent to it.
    assert.equal((await v1("GET", `/tables/${table.id}`)).status, 200);
  });
});
