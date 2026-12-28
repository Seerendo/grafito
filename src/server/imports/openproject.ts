import { createHash, randomUUID } from "node:crypto";
import { emptySettings, minutesOf, type Item, type Note } from "@/domain/imports/items";
import type { SheetValue } from "@/domain/imports/sheet";
import { riskyAttachment, safeFileName } from "@/domain/mail/message";
import type { RelationKind } from "@/domain/projects/package";
import { storableText } from "@/domain/storable";
import type { Sql } from "@/lib/db";
import { deleteBlob, putBlob } from "../blobs.ts";
import { blockUnsafeBlob } from "../clamav.ts";
import { decrypt, encrypt, encryptionReady } from "../crypto.ts";
import { hostOf, safeAddress, Unreached, whyUnreached } from "../outgoing.ts";
import { AnswerTooLong, pinnedRequest, type WebAnswer } from "../pinned-request.ts";
import { LEVEL, ProjectError, requireLevel, type Actor } from "../projects/access.ts";
import { newWorkKey } from "../projects/file-keys.ts";
import { keepWorkFile } from "../projects/files.ts";
import { holdPackage } from "../projects/packages.ts";
import { requireTime } from "../projects/time.ts";
import { checkSpace } from "../space.ts";
import { begin, putRows, type Facts, type ImportRow, type NewRow } from "./store.ts";
import { hereOf, Later, Paused, settle, Stopped, type Row } from "./write.ts";

/**
 * A project of OpenProject, by its official API (v3), only reading. The key is of the person who
 * brings it: what that person does not see there does not come. One request at a time, always to
 * the address that was checked, and nothing it says is an address to go to except its own files.
 */

type Secret = { url: string; key: string; private: boolean };
type Hal = Record<string, unknown>;
type Link = { href?: string | null; title?: string | null };
type Cursor = {
  step: "packages" | "times";
  page: number;
  /** The next row. */
  n: number;
  project: string;
  /** What each of its own fields is called, by the form it is in. */
  schemas: Record<string, Record<string, string>>;
  people: Record<string, string>;
  empty?: number;
};

export type LinkData = { kind: RelationKind | "follows"; from: string; to: string; lag: number };
export type TimeData = {
  package: string;
  person: string;
  day: string;
  minutes: number;
  kind: string;
  note: string;
};

const PAGE = 100;
const MOST_ROWS = 200_000;
/** Pages of one import, and those in a row that may bring nothing: a server says how many it has. */
const MOST_PAGES = 10_000;
const MOST_EMPTY = 20;
/** Names of fields of its own, and forms that say them. */
const MOST_FIELDS = 500;
const MOST_SCHEMAS = 200;
const LONG = 50_000;
const ANSWER_BYTES = 20 * 1024 * 1024;
const FILE_BYTES = 50 * 1024 * 1024;
const WAITS = [0, 5_000, 30_000];

// ── Asking ───────────────────────────────────────────────────────────────────

/** Where a file is kept, apart from the server, cannot be reached: only that file is lost. */
class Elsewhere extends Error {}

type Transport = typeof pinnedRequest;
let transport: Transport = pinnedRequest;
/** Only for the tests. */
export const useTransport = (other: Transport | null) => (transport = other ?? pinnedRequest);

const UNREACHED: Record<string, string> = {
  not_found: "Ese servidor no se encuentra.",
  forbidden_address: "Esa dirección no se permite.",
  private_address: "Es una dirección privada: solo la acepta quien configura los proyectos.",
  certificate: "El certificado de ese servidor no es válido.",
  timeout: "Ese servidor no contesta.",
  connection: "No se pudo conectar con ese servidor.",
};

async function get(
  secret: Secret,
  path: string,
  file = false,
): Promise<WebAnswer & { json: Hal | null }> {
  const base = new URL(secret.url);
  let url = new URL(path, base);
  for (let hop = 0; ; hop += 1) {
    const host = hostOf(url);
    const own = url.origin === base.origin;
    let answer: WebAnswer;
    try {
      answer = await transport({
        address: await safeAddress(host, secret.private && own),
        host,
        port: Number(url.port || 443),
        path: url.pathname + url.search,
        method: "GET",
        // The key only goes to who gave it.
        headers: own
          ? {
              accept: file ? "*/*" : "application/hal+json",
              authorization: `Basic ${Buffer.from(`apikey:${secret.key}`).toString("base64")}`,
              "user-agent": "Grafito",
            }
          : { accept: "*/*", "user-agent": "Grafito" },
        maxBytes: file ? FILE_BYTES : ANSWER_BYTES,
        binary: file,
        timeoutMs: 20_000,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      if (error instanceof AnswerTooLong) throw error;
      if (!own) throw new Elsewhere();
      throw error instanceof Unreached ? error : new Unreached(whyUnreached(error));
    }
    const to = answer.headers.location;
    // Files may be in a store of their own: one step, checked as the first one was.
    if (file && hop < 2 && [301, 302, 303, 307, 308].includes(answer.status) && to) {
      url = new URL(to, url);
      if (url.protocol !== "https:") throw new Elsewhere();
      continue;
    }
    let json: Hal | null = null;
    if (!file && answer.status === 200)
      try {
        json = JSON.parse(answer.body) as Hal;
      } catch {
        json = null;
      }
    return { ...answer, json };
  }
}

/** An answer that has to be there; what is asked to wait, waits. */
async function read(secret: Secret, path: string): Promise<Hal> {
  const answer = await patient(() => get(secret, path));
  if (answer.status === 401)
    throw new Stopped("El servidor no acepta esa clave: revísala y empieza otra importación.");
  if (answer.status === 403 || answer.status === 404)
    throw new Stopped("Ese proyecto no está allí, o la clave no llega a él.");
  if (!answer.json) throw new Stopped("Lo que contesta ese servidor no es de OpenProject.");
  return answer.json;
}

async function patient<T extends WebAnswer>(ask: () => Promise<T>): Promise<T> {
  let answer: T;
  try {
    answer = await ask();
  } catch (error) {
    if (!(error instanceof Unreached)) throw error;
    const message = UNREACHED[error.reason] ?? UNREACHED.connection!;
    if (error.reason === "timeout" || error.reason === "connection")
      throw new Later(WAITS[2]!, message);
    throw new Stopped(message);
  }
  if (answer.status === 429 || answer.status >= 500) {
    const asked = Number(answer.headers["retry-after"]) * 1000;
    throw new Later(
      Math.min(3_600_000, asked > 0 ? asked : 60_000),
      "El otro servidor pide esperar: sigue sola en un rato.",
    );
  }
  return answer;
}

// ── Reading what it says ─────────────────────────────────────────────────────

const text = (value: unknown): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
const links = (one: Hal) => (one._links ?? {}) as Record<string, Link | Link[] | undefined>;
const link = (one: Hal, name: string): Link => {
  const found = links(one)[name];
  return (Array.isArray(found) ? found[0] : found) ?? {};
};
const titleOf = (one: Hal, name: string) => text(link(one, name).title).slice(0, 500);
/** The last part of an address of theirs, which is the id. */
const idOf = (href: unknown): string => /\/([^/?#]+)$/.exec(text(href))?.[1] ?? "";
const raw = (value: unknown): string => text((value as Hal | null)?.raw);
const elements = (page: Hal): Hal[] => {
  const found = (page._embedded as Hal | undefined)?.elements;
  return Array.isArray(found)
    ? found.filter((one): one is Hal => one !== null && typeof one === "object")
    : [];
};
const instant = (value: unknown): number | null => {
  const at = Date.parse(text(value));
  return Number.isFinite(at) ? at : null;
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (value: unknown): string | null => (DAY.test(text(value)) ? text(value) : null);
const duration = (value: unknown): number | null => {
  try {
    return minutesOf(text(value));
  } catch {
    return null;
  }
};
const filter = (name: string, values: readonly string[]) =>
  encodeURIComponent(JSON.stringify([{ [name]: { operator: "=", values } }]));

/** A work package of theirs, in the words of theirs. */
export function itemFrom(one: Hal, names: Record<string, string>): Item {
  const fields: Record<string, SheetValue> = {};
  for (const [key, name] of Object.entries(names)) {
    const linked = links(one)[key];
    const value = linked
      ? (Array.isArray(linked) ? linked : [linked])
          .map((item) => text(item?.title))
          .filter(Boolean)
          .join(", ")
      : one[key];
    const plain =
      value !== null && typeof value === "object" ? raw(value) : (value as SheetValue | undefined);
    if (plain !== undefined && plain !== null && plain !== "")
      fields[name] = typeof plain === "string" ? plain.slice(0, LONG) : plain;
  }
  const at = day(one.date);
  return {
    id: text(one.id),
    // One more than what fits, so that it is still said that it was cut.
    title: text(one.subject).trim().slice(0, 301),
    description: raw(one.description).slice(0, LONG + 1),
    type: titleOf(one, "type"),
    status: titleOf(one, "status"),
    priority: titleOf(one, "priority"),
    severity: "",
    assignee: titleOf(one, "assignee"),
    responsible: titleOf(one, "responsible"),
    author: titleOf(one, "author"),
    parent: idOf(link(one, "parent").href),
    follows: [],
    version: titleOf(one, "version"),
    labels: [],
    startDate: at ?? day(one.startDate),
    endDate: at ?? day(one.dueDate),
    deadline: null,
    estimated: duration(one.estimatedTime),
    progress: typeof one.percentageDone === "number" ? one.percentageDone : null,
    createdAt: instant(one.createdAt),
    // It does not say when it was closed: the last change is the nearest thing.
    closedAt: instant(one.updatedAt),
    fields,
  };
}

/** Theirs, as one of ours: which way it goes and what it is called. */
const RELATIONS: Record<string, [RelationKind | "follows", boolean]> = {
  relates: ["relates", false],
  duplicates: ["duplicates", false],
  duplicated: ["duplicates", true],
  blocks: ["blocks", false],
  blocked: ["blocks", true],
  requires: ["requires", false],
  required: ["requires", true],
  // «A precedes B»: B waits for A.
  precedes: ["follows", false],
  follows: ["follows", true],
};

export function linkFrom(one: Hal): LinkData | null {
  const known = RELATIONS[text(one.type)];
  const [from, to] = [idOf(link(one, "from").href), idOf(link(one, "to").href)];
  if (!known || !from || !to) return null;
  const [kind, back] = known;
  const lag = Number(one.lag ?? one.delay ?? 0);
  return {
    kind,
    from: back ? to : from,
    to: back ? from : to,
    lag: Number.isInteger(lag) ? Math.max(-3650, Math.min(3650, lag)) : 0,
  };
}

// ── Beginning ────────────────────────────────────────────────────────────────

export type OpenProjectAsk = {
  projectId: string;
  url: string;
  key: string;
  project: string;
  allowPrivate: boolean;
};

/** Look at the project once with the key; then the loop reads it. */
export async function takeOpenProject(
  sql: Sql,
  actor: Actor,
  ask: OpenProjectAsk,
): Promise<{ id: string }> {
  await requireLevel(sql, actor.id, ask.projectId, LEVEL.manage);
  if (ask.allowPrivate && !actor.configures)
    throw new ProjectError(UNREACHED.private_address!, "forbidden");
  if (!encryptionReady())
    throw new ProjectError("Falta GRAFITO_ENCRYPTION_KEY: sin ella no se guardan secretos.");
  let url: URL;
  try {
    url = new URL(ask.url.trim());
  } catch {
    throw new ProjectError("Escribe la dirección entera, con https://.");
  }
  if (url.protocol !== "https:" || url.username || url.password)
    throw new ProjectError("Escribe la dirección entera, con https://.");
  // It may be under a folder of its server.
  const base = `${url.origin}${url.pathname.replace(/\/(projects(\/.*)?|api(\/.*)?)?$/, "")}/`;
  const secret: Secret = { url: base, key: ask.key.trim(), private: ask.allowPrivate };
  // Of an address pasted whole, the part that names it.
  const wanted = (/\/projects\/([^/?#]+)/.exec(ask.project)?.[1] ?? ask.project).trim();
  if (!secret.key || !/^[\w.-]{1,200}$/.test(wanted))
    throw new ProjectError("Faltan la clave o el identificador del proyecto.");
  let found: Hal;
  try {
    found = await read(secret, `api/v3/projects/${encodeURIComponent(wanted)}`);
  } catch (error) {
    if (error instanceof Stopped || error instanceof Later) throw new ProjectError(error.message);
    if (error instanceof AnswerTooLong)
      throw new ProjectError("Lo que contesta ese servidor no es de OpenProject.");
    throw error;
  }
  const project = text(found.id);
  if (found._type !== "Project" || !project)
    throw new ProjectError("Lo que contesta ese servidor no es de OpenProject.");
  const cursor: Cursor = { step: "packages", page: 1, n: 1, project, schemas: {}, people: {} };
  return sql.transaction(async (tx) => {
    const id = await begin(tx, actor, ask.projectId, {
      source: "openproject",
      origin: `openproject:${base}${project}`,
      label: text(found.name).slice(0, 200) || wanted,
      state: "reading",
      settings: emptySettings(),
      facts: { fields: [], missed: [] },
      secret: encrypt(JSON.stringify(secret)),
    });
    await tx`update work_import set cursor = ${JSON.stringify(cursor)}::jsonb where id = ${id}`;
    return { id };
  });
}

const secretOf = (row: ImportRow): Secret => {
  if (!row.secret) throw new Stopped("La clave ya no está: empieza otra importación.");
  return JSON.parse(decrypt(row.secret)) as Secret;
};

// ── Reading it, a page each time ─────────────────────────────────────────────

/** One page more; false when there are no more, and then a person says what its words mean. */
export async function readMore(sql: Sql, actor: Actor, row: ImportRow): Promise<boolean> {
  const secret = secretOf(row);
  const cursor = structuredClone(row.cursor) as Cursor;
  const facts: Facts = structuredClone(row.facts);
  const rows: NewRow[] = [];
  let more: boolean;
  if (cursor.page > MOST_PAGES || (cursor.empty ?? 0) > MOST_EMPTY)
    throw new Stopped("Ese servidor no termina de decir lo que tiene.");
  if (cursor.step === "packages") {
    const page = await read(
      secret,
      `api/v3/projects/${cursor.project}/work_packages?offset=${cursor.page}&pageSize=${PAGE}` +
        `&filters=%5B%5D&includeSubprojects=false&sortBy=${encodeURIComponent('[["id","asc"]]')}`,
    );
    const mine = elements(page).filter(
      (one) => !link(one, "project").href || idOf(link(one, "project").href) === cursor.project,
    );
    const fields = new Set(facts.fields);
    for (const one of mine) {
      const names = await namesIn(secret, cursor, text(link(one, "schema").href));
      const item = itemFrom(one, names);
      for (const role of ["assignee", "responsible", "author"]) {
        const { href, title } = link(one, role);
        if (href && title) cursor.people[idOf(href)] = title.slice(0, 200);
      }
      for (const name of Object.keys(item.fields)) if (fields.size < MOST_FIELDS) fields.add(name);
      rows.push({ kind: "package", external: item.id, data: item });
      rows.push({ kind: "detail", external: item.id, data: { id: item.id } });
    }
    facts.fields = [...fields];
    const ids = mine.map((one) => text(one.id)).filter(Boolean);
    if (ids.length) rows.push(...(await linksAmong(secret, ids, facts)));
    more = hasMore(page, cursor.page);
    cursor.page += 1;
    if (!more) Object.assign(cursor, { step: "times", page: 1 });
    more = true;
  } else {
    const answer = await patient(() =>
      get(
        secret,
        `api/v3/time_entries?offset=${cursor.page}&pageSize=${PAGE}` +
          `&filters=${filter("project", [cursor.project])}`,
      ),
    );
    if (!answer.json) miss(facts, "Las horas");
    for (const one of answer.json ? elements(answer.json) : []) {
      const [spent, minutes] = [day(one.spentOn), duration(one.hours)];
      // What it hangs from is called `entity` since version 16.
      const on = idOf(link(one, "entity").href ?? link(one, "workPackage").href);
      if (!on || !spent || !minutes) continue;
      rows.push({
        kind: "time",
        external: text(one.id),
        data: {
          package: on,
          person: titleOf(one, "user"),
          day: spent,
          minutes,
          kind: titleOf(one, "activity"),
          note: raw(one.comment).slice(0, 2000),
        } satisfies TimeData,
      });
    }
    more = !!answer.json && hasMore(answer.json, cursor.page);
    cursor.page += 1;
  }
  cursor.empty = rows.length ? 0 : (cursor.empty ?? 0) + 1;
  if (cursor.n + rows.length > MOST_ROWS)
    throw new Stopped("El proyecto es demasiado grande para traerlo de una vez.");
  await sql.transaction(async (tx) => {
    await requireLevel(tx, actor.id, row.project_id, LEVEL.manage);
    const [still] = await tx<{ state: string; n: number | null }>`
      select state, (cursor ->> 'n')::float8 as n from work_import where id = ${row.id} for update
    `;
    // Another server went on with it, for this one took too long.
    if (still?.state !== "reading" || Number(still.n) !== (row.cursor as Cursor).n)
      throw new Paused();
    // A relation is read from both of its ends.
    const known = new Set(
      (
        await tx<{ external_id: string }>`
          select external_id from work_import_row where import_id = ${row.id} and kind = 'link'
        `
      ).map((one) => one.external_id),
    );
    const fresh = rows.filter((one) => one.kind !== "link" || !known.has(one.external));
    await putRows(tx, row.id, cursor.n, fresh);
    cursor.n += fresh.length;
    await tx`
      update work_import set cursor = ${more ? JSON.stringify(cursor) : null}::jsonb,
        facts = ${JSON.stringify({ ...facts, ...(!more && { people: cursor.people }) })}::jsonb,
        state = ${more ? "reading" : "draft"}, problem = ''
      where id = ${row.id}
    `;
  });
  Object.assign(row, { cursor, facts });
  return more;
}

const miss = (facts: Facts, what: string) => {
  if (!facts.missed!.includes(what)) facts.missed!.push(what);
};

function hasMore(page: Hal, at: number): boolean {
  const size = Number(page.pageSize ?? PAGE);
  // Its server may give fewer than what was asked for: what counts is what it says.
  return elements(page).length > 0 && at * size < Number(page.total ?? 0);
}

async function namesIn(
  secret: Secret,
  cursor: Cursor,
  href: string,
): Promise<Record<string, string>> {
  const id = idOf(href);
  if (!/^\d+-\d+$/.test(id)) return {};
  if (!cursor.schemas[id]) {
    if (Object.keys(cursor.schemas).length >= MOST_SCHEMAS) return {};
    const answer = await patient(() => get(secret, `api/v3/work_packages/schemas/${id}`));
    const names = Object.entries(answer.json ?? {}).flatMap(([key, value]) => {
      const name = text((value as Hal | null)?.name).trim();
      return /^customField\d+$/.test(key) && name ? [[key, name.slice(0, 200)]] : [];
    });
    cursor.schemas[id] = Object.fromEntries(names.slice(0, MOST_FIELDS));
  }
  return cursor.schemas[id]!;
}

async function linksAmong(secret: Secret, ids: string[], facts: Facts): Promise<NewRow[]> {
  const found = new Map<string, NewRow>();
  for (let page = 1; ; page += 1) {
    const answer = await patient(() =>
      get(
        secret,
        `api/v3/relations?offset=${page}&pageSize=${PAGE}&filters=${filter("involved", ids)}`,
      ),
    );
    if (!answer.json) {
      miss(facts, "Las relaciones");
      break;
    }
    for (const one of elements(answer.json)) {
      const data = linkFrom(one);
      if (data) found.set(text(one.id), { kind: "link", external: text(one.id), data });
      // «includes» and «partof»: here a package is inside only one.
      else miss(facts, "Las relaciones de un tipo que aquí no existe");
    }
    if (!hasMore(answer.json, page) || page >= 100) break;
  }
  return [...found.values()];
}

// ── What hangs from a package ────────────────────────────────────────────────

const known = async (tx: Sql, row: ImportRow, kind: string, external: string) =>
  !!(
    await tx`
      select 1 from work_import_item where project_id = ${row.project_id} and origin = ${row.origin}
        and kind = ${kind} and external_id = ${external}
    `
  )[0];

const note = (tx: Sql, row: ImportRow, kind: string, external: string, packageId: string) => tx`
  insert into work_import_item (project_id, origin, kind, external_id, import_id, package_id, at)
  values (${row.project_id}, ${row.origin}, ${kind}, ${external}, ${row.id}, ${packageId},
    ${Date.now()}::bigint)
`;

/** Somebody of the other server: whoever has that name here did not say it. */
const there = (name: string) => (name ? `${name.slice(0, 180)} (OpenProject)` : "OpenProject");

export async function bringTime(tx: Sql, actor: Actor, row: ImportRow, n: number, data: TimeData) {
  const [at] = await tx<{ external_id: string }>`
    select external_id from work_import_row where import_id = ${row.id} and n = ${n}::integer
  `;
  const external = at!.external_id;
  if (!row.settings.times || (await known(tx, row, "time", external)))
    return settle(tx, row, n, "same");
  const mine = await hereOf(tx, row, data.package);
  if (!mine)
    return settle(tx, row, n, "failed", [
      { message: "Lo suyo no ha venido: {value}", vars: { value: data.package } },
    ]);
  const held = await holdPackage(tx, actor, mine.id);
  // Of whoever a person said that it is; if nobody, with their name, and of nobody.
  const userId = row.settings.words.person[data.person] || null;
  const [person] = userId
    ? await tx<{ name: string }>`select name from "user" where id = ${userId}`
    : [];
  await requireTime(tx, held, person ? userId : null, data.day, data.minutes);
  await tx`
    insert into work_time_entry (id, project_id, package_id, user_id, user_name, spent_on, minutes,
      kind, note, created_at, updated_at)
    values (${randomUUID()}, ${row.project_id}, ${mine.id}, ${person ? userId : null},
      ${person?.name ?? there(data.person)}, ${data.day}::date, ${data.minutes}::integer,
      ${data.kind.slice(0, 80)}, ${storableText(data.note).slice(0, 2000)}, ${Date.now()}::bigint,
      ${Date.now()}::bigint)
  `;
  await note(tx, row, "time", external, mine.id);
  return settle(
    tx,
    row,
    n,
    "done",
    person
      ? []
      : [
          {
            message: "Sus horas quedan a nombre de {value}, sin cuenta.",
            vars: { value: data.person },
          },
        ],
  );
}

/** Its comments and its files, asked for now. */
export async function bringDetail(sql: Sql, actor: Actor, row: ImportRow, one: Row): Promise<void> {
  const mine = await hereOf(sql, row, one.external_id);
  if (!mine || (!row.settings.comments && !row.settings.files))
    return settle(sql, row, one.n, "same");
  const secret = secretOf(row);
  const notes: Note[] = [];
  const at = `api/v3/work_packages/${encodeURIComponent(one.external_id)}`;
  if (row.settings.comments) await comments(sql, row, secret, at, mine.id, notes);
  if (row.settings.files) await files(sql, actor, row, secret, at, mine.id, notes);
  await settle(sql, row, one.n, "done", notes, mine.id);
}

async function comments(
  sql: Sql,
  row: ImportRow,
  secret: Secret,
  at: string,
  packageId: string,
  notes: Note[],
): Promise<void> {
  const answer = await patient(() => get(secret, `${at}/activities`));
  if (!answer.json) return void notes.push({ message: "Sus comentarios no se dejaron leer." });
  const people = { ...(row.facts as { people?: Record<string, string> }).people };
  const said = elements(answer.json).filter((one) => raw(one.comment).trim());
  // Fewer people see those there than would see them here.
  const hidden = said.filter((one) => one.internal === true).length;
  if (hidden)
    notes.push({
      message: "Comentarios internos que no se traen: {value}",
      vars: { value: String(hidden) },
    });
  for (const one of said.filter((it) => it.internal !== true)) {
    const { href, title } = link(one, "user");
    const by = idOf(href);
    if (by && !title && !people[by] && /^\d+$/.test(by)) {
      const person = await patient(() => get(secret, `api/v3/users/${by}`));
      people[by] = text(person.json?.name).slice(0, 200);
    }
    const external = text(one.id);
    await sql.transaction(async (tx) => {
      await tx`select set_config('grafito.quiet_import', 'on', true)`;
      await tx`select 1 from work_import where id = ${row.id} for share`;
      if (!external || (await known(tx, row, "comment", external))) return;
      await tx`
        insert into work_comment (id, package_id, author_name, body, created_at)
        values (${randomUUID()}, ${packageId}, ${there(text(title) || (people[by] ?? ""))},
          ${storableText(raw(one.comment)).trim().slice(0, 50_000)},
          ${Math.min(instant(one.createdAt) ?? Date.now(), Date.now())}::bigint)
      `;
      await note(tx, row, "comment", external, packageId);
    });
  }
}

async function files(
  sql: Sql,
  actor: Actor,
  row: ImportRow,
  secret: Secret,
  at: string,
  packageId: string,
  notes: Note[],
): Promise<void> {
  const answer = await patient(() => get(secret, `${at}/attachments`));
  if (!answer.json) return void notes.push({ message: "Sus archivos no se dejaron leer." });
  for (const one of elements(answer.json)) {
    const external = text(one.id);
    if (!/^\d+$/.test(external) || (await known(sql, row, "file", external))) continue;
    const name = safeFileName(text(one.fileName), "adjunto");
    const left = (message: string) => notes.push({ message, vars: { value: name } });
    const size = Number(one.fileSize ?? 0);
    if (riskyAttachment(name)) {
      left("No se trae por ser de un tipo peligroso: {value}");
      continue;
    }
    if (size > FILE_BYTES) {
      left("Pasa de 50 MB y no se trae: {value}");
      continue;
    }
    const room = { ownerId: actor.id, portfolioId: null, uploaderId: actor.id };
    if (await checkSpace(sql, { ...room, bytes: size })) {
      left("No queda sitio para él: {value}");
      continue;
    }
    let bytes: Uint8Array | undefined;
    try {
      const got = await patient(() => get(secret, `api/v3/attachments/${external}/content`, true));
      if (got.status === 200) bytes = got.bytes;
    } catch (error) {
      if (!(error instanceof AnswerTooLong || error instanceof Elsewhere)) throw error;
    }
    if (!bytes) {
      left("No se pudo descargar: {value}");
      continue;
    }
    // What it weighs, and not what it was said to.
    if (await checkSpace(sql, { ...room, bytes: bytes.byteLength })) {
      left("No queda sitio para él: {value}");
      continue;
    }
    const sum = one.digest as { algorithm?: string; hash?: string } | undefined;
    if (
      sum?.hash &&
      (sum.algorithm === "md5" || sum.algorithm === "sha256") &&
      createHash(sum.algorithm).update(bytes).digest("hex") !== text(sum.hash).toLowerCase()
    ) {
      left("Llegó distinto de como estaba, y no se guarda: {value}");
      continue;
    }
    const type = text(one.contentType);
    const mime = /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "application/octet-stream";
    const key = newWorkKey(actor.id);
    await putBlob(sql, key, bytes, mime);
    const blocked = await blockUnsafeBlob(sql, key);
    // Without an antivirus that answers, it is not decided now.
    if (blocked && blocked.status >= 500) {
      await deleteBlob(sql, key).catch(() => undefined);
      throw new Later(60_000, blocked.message);
    }
    if (blocked) {
      left("El antivirus no lo deja pasar: {value}");
      continue;
    }
    try {
      await sql.transaction(async (tx) => {
        await keepWorkFile(tx, actor, {
          packageId,
          key,
          name,
          mime,
          size: bytes!.byteLength,
          evidence: false,
        });
        await note(tx, row, "file", external, packageId);
      });
    } catch (error) {
      await deleteBlob(sql, key).catch(() => undefined);
      if (!(error instanceof ProjectError)) throw error;
      left("No cabe en su paquete: {value}");
    }
  }
}
