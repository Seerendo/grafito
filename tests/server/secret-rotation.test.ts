import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../../src/lib/db.ts";
import { openProviderConfig, sealProviderConfig } from "../../src/lib/auth/provider-secrets.ts";
import { encrypt, encryptionReady, open, setKeyMismatch } from "../../src/server/crypto.ts";
import { rotateSecrets } from "../../src/server/secret-rotation.ts";

/** Key rotation over a real (embedded) Postgres: every stored secret must survive it. */

const A = "clave-a-de-pruebas-suficientemente-larga-0001";
const B = "clave-b-de-pruebas-suficientemente-larga-0002";
const C = "clave-c-de-pruebas-suficientemente-larga-0003";

const db = new PGlite();
const query = async (text: string, params: unknown[] = []) =>
  (await db.query(text, params)).rows as Record<string, string>[];
const sql = Object.assign(
  async (strings: TemplateStringsArray, ...values: unknown[]) =>
    query(
      strings.reduce((text, part, index) => `${text}$${index}${part}`),
      values,
    ),
  { query },
) as unknown as Sql;

await db.exec(`
  create table git_link (id text primary key, token text not null);
  create table app_setting (key text primary key, value text not null);
  create table mail_account (id text primary key, secret text not null default '');
  create table auth_provider (id text primary key, config text not null default '{}');
  create table work_hook (id text primary key, secret text not null);
  create table work_repo (id text primary key, secret text not null, signing text not null);
  create table clinic_secret (id text primary key, secret text not null);
  create table clinic_patient (id text primary key, key text not null);
`);
after(() => db.close());

function keys(current: string | null, previous: string | null = null): void {
  if (current) process.env.GRAFITO_ENCRYPTION_KEY = current;
  else delete process.env.GRAFITO_ENCRYPTION_KEY;
  if (previous) process.env.GRAFITO_ENCRYPTION_KEY_PREVIOUS = previous;
  else delete process.env.GRAFITO_ENCRYPTION_KEY_PREVIOUS;
}

beforeEach(async () => {
  setKeyMismatch(false);
  await db.exec(
    "truncate git_link, app_setting, mail_account, auth_provider, work_hook, work_repo, clinic_secret, clinic_patient",
  );
  keys(A);
  await query("insert into git_link values ('g', $1)", [encrypt("git")]);
  await query("insert into app_setting values ('mail_password', $1)", [encrypt("smtp")]);
  await query("insert into work_hook values ('h', $1)", [encrypt("hook")]);
  await query("insert into work_repo values ('r', $1, $2)", [encrypt("repo"), encrypt("sign")]);
  await query("insert into mail_account values ('m', $1), ('vacía', '')", [encrypt("imap")]);
  await query("insert into auth_provider values ('ldap', $1), ('google', '{}')", [
    JSON.stringify({ url: "ldap://x", bindPassword: "servicio" }),
  ]);
});

async function stored(): Promise<string[]> {
  const rows = await query(`
    select token as value from git_link
    union all select value from app_setting where key = 'mail_password'
    union all select secret from mail_account where id = 'm'
    union all select secret from work_hook
    union all select secret from work_repo union all select signing from work_repo
    union all select config::jsonb ->> 'bindPassword' from auth_provider where id = 'ldap'
  `);
  return rows.map((row) => open(row.value!).value).sort();
}

const ALL = ["git", "hook", "imap", "repo", "servicio", "sign", "smtp"];

test("al quitar la clave anterior, todos los secretos siguen abriendo (SEC-01)", async () => {
  await rotateSecrets(sql);
  keys(B, A);
  assert.deepEqual(await rotateSecrets(sql), { key: "ok", resealed: 7, unreadable: 0 });
  keys(B);
  assert.deepEqual(await stored(), ALL);
  assert.deepEqual(await rotateSecrets(sql), { key: "ok", resealed: 0, unreadable: 0 });
});

test("los secretos de LDAP y OAuth guardados en claro se cifran y el resto no cambia", async () => {
  const report = await rotateSecrets(sql);
  assert.equal(report.resealed, 1);
  const [row] = await query("select config from auth_provider where id = 'ldap'");
  assert.ok(!row!.config!.includes("servicio"));
  const config = JSON.parse(row!.config!) as { url: string; bindPassword: string };
  assert.equal(config.url, "ldap://x");
  assert.equal(openProviderConfig(config).bindPassword, "servicio");
});

test("una rotación cortada a la mitad se completa en el siguiente arranque", async () => {
  await rotateSecrets(sql);
  keys(B, A);
  const broken = Object.assign(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings[0]!.includes("update mail_account")) throw new Error("corte");
      return (sql as unknown as (s: TemplateStringsArray, ...v: unknown[]) => unknown)(
        strings,
        ...values,
      );
    },
    { query },
  ) as unknown as Sql;
  await assert.rejects(rotateSecrets(broken), /corte/);
  assert.equal((await rotateSecrets(sql)).key, "ok");
  keys(B);
  assert.deepEqual(await stored(), ALL);
});

test("con una clave que no es la de la base no se cifra nada nuevo", async () => {
  await rotateSecrets(sql);
  keys(C);
  assert.equal((await rotateSecrets(sql)).key, "mismatch");
  assert.equal(encryptionReady(), false);
  assert.throws(() => encrypt("x"), /no es la de esta base/);
  // The right key back: everything as before.
  keys(A);
  assert.equal((await rotateSecrets(sql)).key, "ok");
  assert.deepEqual(await stored(), ALL);
});

test("un secreto cambiado durante la rotación no se pisa", async () => {
  await rotateSecrets(sql);
  keys(B, A);
  const fresh = encrypt("renovado");
  const racing = Object.assign(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings[0]!.includes("update mail_account"))
        await query("update mail_account set secret = $1 where id = 'm'", [fresh]);
      return (sql as unknown as (s: TemplateStringsArray, ...v: unknown[]) => unknown)(
        strings,
        ...values,
      );
    },
    { query },
  ) as unknown as Sql;
  await rotateSecrets(racing);
  const [row] = await query("select secret from mail_account where id = 'm'");
  assert.equal(open(row!.secret!).value, "renovado");
});

test("un secreto ilegible se cuenta y no impide el resto", async () => {
  keys(C);
  await query("update git_link set token = $1", [encrypt("perdido")]);
  keys(A);
  assert.equal((await rotateSecrets(sql)).unreadable, 1);
});

test("guardar un proveedor sin poder abrir su secreto lo conserva", () => {
  keys(A);
  const stored = sealProviderConfig({ bindPassword: "servicio" });
  keys(C);
  const opened = openProviderConfig(stored);
  assert.equal(opened.bindPassword, "");
  assert.equal(sealProviderConfig(opened, stored).bindPassword, stored.bindPassword);
});
