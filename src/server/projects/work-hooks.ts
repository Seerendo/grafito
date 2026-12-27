import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { stricter, type Level as ClassLevel } from "@/domain/classification";
import {
  HOOK_GIVEN_UP,
  HOOK_TIMEOUT_MS,
  HOOK_WAITS,
  hookAnswer,
  hookUrlProblem,
  MOST_HOOKS,
  shownUrl,
} from "@/domain/projects/hooks";
import { formatRef } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import { decrypt, encrypt, encryptionReady } from "../crypto.ts";
import { extensionActive } from "../extensions.ts";
import { hostOf, safeAddress, Unreached, whyUnreached } from "../outgoing.ts";
import { pinnedRequest } from "../pinned-request.ts";
import { ProjectError, type Actor } from "./access.ts";
import { cleanName, requireConfigures } from "./catalog.ts";

/**
 * Webhooks (docs/PROJECTS-ENGINE.md, 6.6): addresses outside that whoever configures the projects
 * approves, and that rules may tell. What goes is little, signed, and the same however many times it
 * is sent; of a package that is reserved or confidential, only its reference.
 */

export type HookListed = {
  id: string;
  name: string;
  /** Without what may be a key in it. */
  url: string;
  state: "on" | "off" | "paused";
  reason: string;
  allowPrivate: boolean;
  hasCa: boolean;
  version: number;
  /** How many rules tell it. */
  rules: number;
  waiting: number;
};
export type DeliveryListed = {
  id: string;
  at: number;
  state: "waiting" | "sent" | "failed";
  attempts: number;
  status: number | null;
  problem: string;
  nextAt: number | null;
  project: string | null;
};

export async function readHooks(sql: Sql, actor: Actor): Promise<HookListed[]> {
  requireConfigures(actor);
  const rows = await sql<Omit<HookListed, "hasCa"> & { ca: boolean }>`
    select h.id, h.name, h.url, h.state, h.reason, h.allow_private as "allowPrivate",
      h.ca_pem <> '' as ca, h.version,
      (select count(*)::int from work_rule r
        join work_rule_version v on v.rule_id = r.id and v.number = r.number
        where v.definition -> 'actions' @> jsonb_build_array(jsonb_build_object('hookId', h.id))) as rules,
      (select count(*)::int from work_hook_delivery d
        where d.hook_id = h.id and d.state = 'waiting') as waiting
    from work_hook h order by lower(h.name), h.id
  `;
  return rows.map(({ ca, ...row }) => ({
    ...row,
    url: shownUrl(row.url),
    hasCa: ca,
    version: Number(row.version),
    rules: Number(row.rules),
    waiting: Number(row.waiting),
  }));
}

/** The ones a rule may name. */
export const offeredHooks = (sql: Sql) => sql<{ id: string; name: string }>`
  select id, name from work_hook where state <> 'off' order by lower(name), id
`;

export type HookInput = {
  id?: string;
  version?: number;
  name: string;
  /** Empty when it is the one that was there: it is not shown whole. */
  url: string;
  allowPrivate: boolean;
  /** Null: as it was. */
  caPem: string | null;
};

const newSecret = () => `whsec_${randomBytes(32).toString("base64")}`;

/** Its secret is given once, when it is made. */
export async function saveHook(
  sql: Sql,
  actor: Actor,
  input: HookInput,
): Promise<{ id: string; secret: string | null }> {
  requireConfigures(actor);
  const name = cleanName(input.name);
  const url = input.url.trim();
  if (url || !input.id) {
    const problem = hookUrlProblem(url);
    if (problem) throw new ProjectError(problem);
    await reachable(new URL(url), input.allowPrivate);
  }
  const ca = input.caPem?.trim() ?? null;
  if (ca && !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----$/.test(ca))
    throw new ProjectError("Pega el certificado de la autoridad en formato PEM.");
  if (!encryptionReady())
    throw new ProjectError("Falta GRAFITO_ENCRYPTION_KEY: sin ella no se guardan secretos.");
  const now = Date.now();
  return sql.transaction(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('work-hooks'))`;
    const all = await tx<{ id: string; name: string; version: number; url: string }>`
      select id, name, version, url from work_hook
    `;
    if (all.some((one) => one.id !== input.id && one.name.toLowerCase() === name.toLowerCase()))
      throw new ProjectError("Ya hay un webhook con ese nombre.");
    if (!input.id) {
      if (all.length >= MOST_HOOKS) throw new ProjectError("Hay como mucho 50 webhooks.");
      const id = randomUUID();
      const secret = newSecret();
      await tx`
        insert into work_hook (id, name, url, secret, ca_pem, allow_private, created_by, created_at, updated_at)
        values (${id}, ${name}, ${url}, ${encrypt(secret)}, ${ca ?? ""}, ${input.allowPrivate},
          ${actor.name}, ${now}::bigint, ${now}::bigint)
      `;
      return { id, secret };
    }
    const was = all.find((one) => one.id === input.id);
    if (!was) throw new ProjectError("Ese webhook ya no existe.", "missing");
    if (Number(was.version) !== input.version)
      throw new ProjectError("Otra persona lo ha cambiado. Vuelve a abrirlo.", "conflict");
    await tx`
      update work_hook set name = ${name}, url = ${url || was.url}, allow_private = ${input.allowPrivate},
        ca_pem = coalesce(${ca}, ca_pem), version = version + 1, updated_at = ${now}::bigint
      where id = ${was.id}
    `;
    return { id: was.id, secret: null };
  });
}

/** Said while it is written, and asked again on each delivery. */
async function reachable(url: URL, allowPrivate: boolean): Promise<void> {
  try {
    await safeAddress(hostOf(url), allowPrivate);
  } catch (error) {
    // Not found now it may be later; what is not allowed never is.
    if (error instanceof Unreached && error.reason === "private_address")
      throw new ProjectError(
        "Esa dirección es de la red del servidor. Permítelo si es a propósito.",
      );
    if (error instanceof Unreached && error.reason === "forbidden_address")
      throw new ProjectError(
        "Esa dirección es del propio servidor o de sus servicios: no se puede usar.",
      );
  }
}

export async function setHook(
  sql: Sql,
  actor: Actor,
  id: string,
  what: "on" | "off" | "remove" | "secret",
): Promise<{ name: string; secret: string | null }> {
  requireConfigures(actor);
  const secret = what === "secret" ? newSecret() : null;
  const now = Date.now();
  const rows =
    what === "remove"
      ? await sql<{ name: string }>`delete from work_hook where id = ${id} returning name`
      : secret
        ? await sql<{ name: string }>`
            update work_hook set secret = ${encrypt(secret)}, version = version + 1,
              updated_at = ${now}::bigint where id = ${id} returning name`
        : await sql<{ name: string }>`
            update work_hook set state = ${what}, reason = '', failures = 0,
              version = version + 1, updated_at = ${now}::bigint where id = ${id} returning name`;
  if (!rows[0]) throw new ProjectError("Ese webhook ya no existe.", "missing");
  return { name: rows[0].name, secret };
}

export async function readDeliveries(
  sql: Sql,
  actor: Actor,
  id: string,
): Promise<DeliveryListed[]> {
  requireConfigures(actor);
  const rows = await sql<{
    id: string;
    created_at: number;
    state: DeliveryListed["state"];
    attempts: number;
    status: number | null;
    problem: string;
    run_after: number;
    code: string | null;
  }>`
    select d.id, d.created_at, d.state, d.attempts, d.status, d.problem, d.run_after, c.code
    from work_hook_delivery d
    left join project_code c on c.project_id = d.project_id and c.current
    where d.hook_id = ${id} order by d.created_at desc, d.id limit 50
  `;
  return rows.map((row) => ({
    id: row.id,
    at: Number(row.created_at),
    state: row.state,
    attempts: Number(row.attempts),
    status: row.status === null ? null : Number(row.status),
    problem: row.problem,
    nextAt: row.state === "waiting" ? Number(row.run_after) : null,
    // Which package is not said: who configures may not be in the project.
    project: row.code,
  }));
}

// ── What is told ─────────────────────────────────────────────────────────────

const put = (
  sql: Sql,
  hookId: string,
  type: string,
  data: Record<string, unknown>,
  about: { ruleId: string | null; projectId: string | null; packageId: string | null },
) => {
  const id = `msg_${randomUUID().replaceAll("-", "")}`;
  const now = Date.now();
  const body = JSON.stringify({ type, timestamp: new Date(now).toISOString(), data });
  return sql<{ id: string }>`
    insert into work_hook_delivery (id, hook_id, rule_id, project_id, package_id, body, run_after, created_at)
    values (${id}, ${hookId}, ${about.ruleId}, ${about.projectId}, ${about.packageId}, ${body},
      ${now}::bigint, ${now}::bigint)
    returning id
  `;
};

/** In the transaction of the rule: it is sent only if the rest was done. */
export async function tellHook(
  tx: Sql,
  hookId: string,
  about: { ruleId: string | null; rule: string; packageId: string; note: string },
): Promise<string> {
  const [hook] = await tx<{ name: string; state: string }>`
    select name, state from work_hook where id = ${hookId}
  `;
  if (!hook || hook.state !== "on")
    throw new ProjectError("Ese webhook ya no existe o está apagado.");
  const [row] = await tx<{
    project_id: string;
    code: string;
    number: number;
    title: string;
    reserved: boolean;
    level: ClassLevel;
    project_level: ClassLevel;
    type: string;
    status: string;
    category: string;
    priority: string | null;
    start_date: string | null;
    end_date: string | null;
    deadline: string | null;
  }>`
    select w.project_id, c.code, w.number, w.title, w.reserved, coalesce(w.level, p.level) as level,
      p.level as project_level, t.name as type, s.name as status, s.category, r.name as priority,
      w.start_date::text, w.end_date::text, w.deadline::text
    from work_package w join project p on p.id = w.project_id
    join project_code c on c.project_id = p.id and c.current
    join work_type t on t.id = w.type_id join work_choice s on s.id = w.status_id
    left join work_choice r on r.id = w.priority_id
    where w.id = ${about.packageId}
  `;
  const open =
    !row!.reserved && stricter(stricter(row!.level, row!.project_level), "internal") === "internal";
  const ref = formatRef(row!.code, Number(row!.number));
  const root = (process.env.BETTER_AUTH_URL?.trim() || "").replace(/\/+$/, "");
  await put(
    tx,
    hookId,
    "work_package.rule",
    {
      rule: about.rule,
      ...(about.note ? { note: about.note } : {}),
      project: row!.code,
      ref,
      url: `${root}/projects?work=${ref}`,
      // Of the rest, nothing that says more than its reference.
      ...(open
        ? {
            title: row!.title,
            type: row!.type,
            status: row!.status,
            status_category: row!.category,
            priority: row!.priority,
            start_date: row!.start_date,
            end_date: row!.end_date,
            deadline: row!.deadline,
          }
        : {}),
    },
    { ruleId: about.ruleId, projectId: row!.project_id, packageId: about.packageId },
  );
  return hook.name;
}

/** One that says only that it works, for who configures it. */
export async function pingHook(sql: Sql, actor: Actor, id: string): Promise<DeliveryListed> {
  requireConfigures(actor);
  const [hook] = await sql`select 1 from work_hook where id = ${id}`;
  if (!hook) throw new ProjectError("Ese webhook ya no existe.", "missing");
  const [made] = await put(
    sql,
    id,
    "ping",
    { from: "Grafito" },
    { ruleId: null, projectId: null, packageId: null },
  );
  await sendHooks(sql, { only: made!.id });
  return (await readDeliveries(sql, actor, id)).find((one) => one.id === made!.id)!;
}

/** Given up or not, once more with the same id: the other side knows it again. */
export async function sendAgain(sql: Sql, actor: Actor, deliveryId: string): Promise<void> {
  requireConfigures(actor);
  const rows = await sql`
    update work_hook_delivery set state = 'waiting', attempts = 0, run_after = 0, ended_at = null
    where id = ${deliveryId} and state = 'failed' and body <> '' returning id
  `;
  if (!rows[0]) throw new ProjectError("Esa entrega ya no se puede repetir.", "conflict");
}

// ── Sending it ───────────────────────────────────────────────────────────────

/** `v1,` and the HMAC-SHA256, in base64, of the id, the instant and the body. */
export function signHook(secret: string, id: string, at: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${at}.${body}`).digest("base64")}`;
}

type Due = {
  id: string;
  body: string;
  attempts: number;
  hook_id: string;
  url: string;
  secret: string;
  ca_pem: string;
  allow_private: boolean;
};
const LEASE_MS = 60_000;

const PROBLEMS: Record<string, string> = {
  not_found: "No se encuentra ese servidor.",
  forbidden_address: "Esa dirección es del propio servidor o de sus servicios: no se puede usar.",
  private_address: "Esa dirección es de la red del servidor. Permítelo si es a propósito.",
  certificate: "Su certificado no es válido.",
  timeout: "No respondió a tiempo.",
  connection: "No se pudo conectar.",
};

async function deliver(
  due: Due,
  request: typeof pinnedRequest,
): Promise<{ status: number | null; problem: string }> {
  let secret: string;
  try {
    secret = decrypt(due.secret);
  } catch {
    return { status: null, problem: "Su secreto no se puede abrir. Cámbialo." };
  }
  try {
    const url = new URL(due.url);
    const host = hostOf(url);
    const address = await safeAddress(host, due.allow_private);
    const at = Math.floor(Date.now() / 1000);
    const answer = await request({
      address,
      host,
      port: Number(url.port || 443),
      path: `${url.pathname}${url.search}`,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "Grafito",
        "webhook-id": due.id,
        "webhook-timestamp": String(at),
        "webhook-signature": signHook(secret, due.id, at, due.body),
      },
      body: due.body,
      // What it answers is not kept: only its number is looked at.
      maxBytes: 64 * 1024,
      timeoutMs: HOOK_TIMEOUT_MS,
      signal: AbortSignal.timeout(HOOK_TIMEOUT_MS),
      ca: due.ca_pem || undefined,
    });
    return { status: answer.status, problem: "" };
  } catch (error) {
    const why = error instanceof Unreached ? error.reason : whyUnreached(error);
    return { status: null, problem: PROBLEMS[why]! };
  }
}

/** Those that wait, some at once. A server that stops in the middle leaves them for the next. */
export async function sendHooks(
  sql: Sql,
  {
    only = null,
    now = Date.now(),
    request = pinnedRequest,
  }: { only?: string | null; now?: number; request?: typeof pinnedRequest } = {},
): Promise<number> {
  const due = await sql<Due>`
    with mine as (
      update work_hook_delivery set lease_until = ${now + LEASE_MS}::bigint
      where id in (select d.id from work_hook_delivery d join work_hook h on h.id = d.hook_id
        where d.state = 'waiting' and d.run_after <= ${now}::bigint and d.lease_until < ${now}::bigint
          and (h.state = 'on' or d.id = ${only}) and (${only}::text is null or d.id = ${only})
        order by d.run_after limit 10 for update of d skip locked)
      returning id, body, attempts, hook_id)
    select m.*, h.url, h.secret, h.ca_pem, h.allow_private from mine m join work_hook h on h.id = m.hook_id
  `;
  await Promise.all(
    due.map(async (one) => {
      const { status, problem } = await deliver(one, request);
      const next = status === null ? "again" : hookAnswer(status);
      const wait = HOOK_WAITS[Number(one.attempts)];
      const ended = next === "sent" ? "sent" : next === "gone" || !wait || only ? "failed" : null;
      await sql`
        update work_hook_delivery set attempts = attempts + 1, status = ${status}, problem = ${problem},
          lease_until = 0, state = ${ended ?? "waiting"}, ended_at = ${ended ? Date.now() : null}::bigint,
          run_after = ${now + (wait ?? 0)}::bigint,
          body = case when ${ended === "sent"}::boolean then '' else body end
        where id = ${one.id}
      `;
      // A try by hand says how it went and turns nothing off.
      if (only || !ended) return;
      await sql`
        update work_hook set
          failures = case when ${ended === "sent"}::boolean then 0 else failures + 1 end,
          state = case when state = 'on' and (${next === "gone"}::boolean
            or (${ended === "failed"}::boolean and failures + 1 >= ${HOOK_GIVEN_UP})) then 'paused' else state end,
          reason = case when ${next === "gone"}::boolean then 'El otro lado dice que ya no existe (410).'
            when ${ended === "failed"}::boolean and failures + 1 >= ${HOOK_GIVEN_UP}
              then 'Falló demasiadas veces seguidas.' else reason end
        where id = ${one.hook_id}
      `;
    }),
  );
  return due.length;
}

/** What the server does every few seconds, apart from the rules: a slow one elsewhere does not hold them. */
export async function tendHooks(sql: Sql): Promise<void> {
  if (await extensionActive(sql, "proyectos")) await sendHooks(sql);
}

const KEEP_MS = 30 * 86_400_000;
export async function sweepHooks(sql: Sql, now = Date.now()): Promise<void> {
  await sql`delete from work_hook_delivery where created_at < ${now - KEEP_MS}::bigint`;
}
