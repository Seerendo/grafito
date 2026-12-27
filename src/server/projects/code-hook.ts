import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  eventOf,
  readGitHub,
  readGitLab,
  readRepoUrl,
  repoOf,
  sameVersion,
  type CodeEvent,
  type CodeKind,
  type CodeNews,
  type Provider,
} from "@/domain/projects/code";
import { readAlert, type Report } from "@/domain/projects/findings";
import { MAX_REFS, refsIn } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import { decrypt, encrypt, encryptionReady } from "../crypto.ts";
import {
  holdOpenProject,
  holdProject,
  LEVEL,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "./access.ts";
import { sourceOfRepo, takeReport } from "./findings.ts";
import { requireSeen } from "./packages.ts";
import { writeVersion } from "./versions.ts";

/**
 * GitHub and GitLab (docs/PROJECTS-ENGINE.md, 6.7). A project listens to a repository: nothing is
 * asked to the other side, so there is no token of it to keep. What comes links code to packages of
 * that project and of no other; a state only changes by a rule, if its flow lets it.
 */

export type RepoListed = {
  id: string;
  provider: Provider;
  url: string;
  state: "on" | "off";
  releases: boolean;
  signed: boolean;
  lastAt: number | null;
  problem: string;
};
const MOST_REPOS = 20;
const newSecret = () => randomBytes(32).toString("base64url");

export async function readRepos(sql: Sql, actor: Actor, projectId: string): Promise<RepoListed[]> {
  await requireLevel(sql, actor.id, projectId, LEVEL.manage);
  const rows = await sql<{
    id: string;
    provider: Provider;
    base_url: string;
    repo: string;
    state: "on" | "off";
    releases: boolean;
    signed: boolean;
    last_at: number | null;
    problem: string;
  }>`
    select id, provider, base_url, repo, state, releases, signing <> '' as signed, last_at, problem
    from work_repo where project_id = ${projectId} order by lower(repo), id
  `;
  return rows.map((row) => ({
    id: row.id,
    provider: row.provider,
    url: `${row.base_url}/${row.repo}`,
    state: row.state,
    releases: row.releases,
    signed: row.signed,
    lastAt: row.last_at === null ? null : Number(row.last_at),
    problem: row.problem,
  }));
}

/** Its secret is given once, to be written on the other side. */
export function linkRepo(
  sql: Sql,
  actor: Actor,
  input: { projectId: string; provider: Provider; url: string },
): Promise<{ id: string; secret: string }> {
  const at = readRepoUrl(input.url);
  if (!at)
    throw new ProjectError("Escribe la dirección del repositorio, como se abre en el navegador.");
  requireSeal();
  return sql.transaction(async (tx) => {
    await holdOpenProject(tx, input.projectId);
    await requireLevel(tx, actor.id, input.projectId, LEVEL.manage);
    const all = await tx<{ same: boolean }>`
      select provider = ${input.provider} and base_url = ${at.baseUrl}
        and lower(repo) = lower(${at.repo}) as same
      from work_repo where project_id = ${input.projectId}
    `;
    if (all.some((one) => one.same))
      throw new ProjectError("Ese repositorio ya está enlazado con el proyecto.");
    if (all.length >= MOST_REPOS) throw new ProjectError("Hay como mucho 20 repositorios.");
    const id = randomUUID();
    const secret = newSecret();
    await tx`
      insert into work_repo (id, project_id, provider, base_url, repo, secret, created_by, created_at)
      values (${id}, ${input.projectId}, ${input.provider}, ${at.baseUrl}, ${at.repo},
        ${encrypt(secret)}, ${actor.id}, ${Date.now()}::bigint)
    `;
    await writeChange(tx, input.projectId, actor, "repo-linked", [{ field: "name", to: at.repo }]);
    return { id, secret };
  });
}

function requireSeal() {
  if (!encryptionReady())
    throw new ProjectError("Falta GRAFITO_ENCRYPTION_KEY: sin ella no se guardan secretos.");
}

export type RepoChange =
  | { what: "on" | "off" | "remove" | "secret" }
  | { what: "releases"; on: boolean }
  /** The one that GitLab makes; empty, none. */
  | { what: "signing"; token: string };

export function changeRepo(
  sql: Sql,
  actor: Actor,
  id: string,
  change: RepoChange,
): Promise<{ projectId: string; secret: string | null }> {
  return sql.transaction(async (tx) => {
    const gone = () => new ProjectError("Ese repositorio ya no está enlazado.", "missing");
    const [place] = await tx<{ project_id: string }>`
      select project_id from work_repo where id = ${id}
    `;
    if (!place) throw gone();
    const projectId = place.project_id;
    // What stops something can be done in an archived one.
    if (change.what === "off" || change.what === "remove") await holdProject(tx, projectId);
    else await holdOpenProject(tx, projectId);
    await requireLevel(tx, actor.id, projectId, LEVEL.manage);
    const [row] = await tx<{ repo: string; provider: Provider }>`
      select repo, provider from work_repo where id = ${id} for update
    `;
    if (!row) throw gone();
    let secret: string | null = null;
    if (change.what === "remove") await tx`delete from work_repo where id = ${id}`;
    else if (change.what === "secret") {
      requireSeal();
      secret = newSecret();
      await tx`update work_repo set secret = ${encrypt(secret)} where id = ${id}`;
    } else if (change.what === "releases")
      // Who asks for it is who gives the versions as released.
      await tx`
        update work_repo set releases = ${change.on}, created_by = ${actor.id} where id = ${id}
      `;
    else if (change.what === "signing") {
      const token = change.token.trim();
      if (row.provider !== "gitlab" || (token && !/^whsec_[A-Za-z0-9+/_=-]{16,200}$/.test(token)))
        throw new ProjectError("Pega el token de firma que da GitLab: empieza por whsec_.");
      if (token) requireSeal();
      await tx`update work_repo set signing = ${token ? encrypt(token) : ""} where id = ${id}`;
    } else await tx`update work_repo set state = ${change.what}, problem = '' where id = ${id}`;
    await writeChange(
      tx,
      projectId,
      actor,
      change.what === "remove" ? "repo-unlinked" : "repo-changed",
      [{ field: "name", to: row.repo }],
    );
    return { projectId, secret };
  });
}

// ── What comes ───────────────────────────────────────────────────────────────

const same = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
/** How far from now a signed instant may be. */
const MARGIN_S = 5 * 60;

export type Hook = {
  id: string;
  projectId: string;
  provider: Provider;
  secret: string;
  signing: string;
};

/** The one an address names; null when there is none, or nothing is listened to. */
export async function openHook(sql: Sql, id: string): Promise<Hook | null> {
  const [row] = await sql<{
    id: string;
    project_id: string;
    provider: Provider;
    secret: string;
    signing: string;
  }>`
    select r.id, r.project_id, r.provider, r.secret, r.signing
    from work_repo r join project p on p.id = r.project_id
    where r.id = ${id} and r.state = 'on' and p.archived_at is null
  `;
  return row
    ? {
        id: row.id,
        projectId: row.project_id,
        provider: row.provider,
        secret: decrypt(row.secret),
        signing: row.signing ? decrypt(row.signing) : "",
      }
    : null;
}

/** Whether it brings anything to be checked at all, before its body is read. */
export const isSigned = (headers: Headers): boolean =>
  ["x-hub-signature-256", "webhook-signature", "x-gitlab-token"].some((name) => headers.get(name));

/**
 * Whether the other side sent this body. With a signing token, GitLab has to sign: its plain token
 * alone would let the check be skipped.
 */
export function isGenuine(hook: Hook, headers: Headers, body: string, now = Date.now()): boolean {
  if (hook.provider === "github") {
    const expected = createHmac("sha256", hook.secret).update(body).digest("hex");
    return same(headers.get("x-hub-signature-256") ?? "", `sha256=${expected}`);
  }
  if (!hook.signing) return same(headers.get("x-gitlab-token") ?? "", hook.secret);
  const at = headers.get("webhook-timestamp") ?? "";
  if (!/^\d{1,12}$/.test(at) || Math.abs(now / 1000 - Number(at)) > MARGIN_S) return false;
  const key = Buffer.from(hook.signing.replace(/^whsec_/, ""), "base64");
  const signed = createHmac("sha256", key)
    .update(`${headers.get("webhook-id") ?? ""}.${at}.${body}`)
    .digest("base64");
  return (headers.get("webhook-signature") ?? "")
    .split(" ")
    .some((one) => same(one, `v1,${signed}`));
}

type RepoRow = {
  base_url: string;
  repo: string;
  remote_id: string | null;
  releases: boolean;
  created_by: string | null;
};
const noteOf = (tx: Sql, hook: Hook, now: number) => (problem: string) =>
  tx`update work_repo set last_at = ${now}::bigint, problem = ${problem} where id = ${hook.id}`;

/** The link, held, if what came is of its repository; the first one says which it is. */
async function admit(
  tx: Sql,
  hook: Hook,
  from: { id: string; name: string },
  now: number,
): Promise<RepoRow | null> {
  // The project first, as everywhere: a release may change a version.
  await holdOpenProject(tx, hook.projectId);
  const [repo] = await tx<RepoRow>`
    select base_url, repo, remote_id, releases, created_by from work_repo
    where id = ${hook.id} and state = 'on' for update
  `;
  if (!repo) return null;
  if (
    repo.remote_id
      ? repo.remote_id === from.id
      : repo.repo.toLowerCase() === from.name.toLowerCase()
  )
    return repo;
  await noteOf(tx, hook, now)("Llegó un aviso de otro repositorio, y no se tuvo en cuenta.");
  return null;
}

/** An alert of the security of the repository. Told again, or late, it changes nothing. */
async function takeAlert(sql: Sql, hook: Hook, raw: unknown, alert: Report): Promise<string[]> {
  const from = repoOf(raw);
  if (!from) return [];
  const now = Date.now();
  const ours = await sql.transaction(async (tx) => {
    if (!(await admit(tx, hook, from, now))) return false;
    await tx`
      update work_repo set remote_id = ${from.id}, repo = ${from.name}, last_at = ${now}::bigint,
        problem = '' where id = ${hook.id}
    `;
    return true;
  });
  const source = ours ? await sourceOfRepo(sql, hook.id) : null;
  return source ? (await takeReport(sql, source, alert)).packages : [];
}

/** What was linked, to tell who is looking at it. */
export async function takeDelivery(
  sql: Sql,
  hook: Hook,
  event: string,
  body: string,
): Promise<string[]> {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return [];
  }
  const alert = hook.provider === "github" ? readAlert(event, raw) : null;
  if (alert) return takeAlert(sql, hook, raw, alert);
  const read = hook.provider === "github" ? readGitHub(event, raw) : readGitLab(raw);
  if (!read) return [];
  const now = Date.now();
  return sql.transaction(async (tx) => {
    const repo = await admit(tx, hook, read.repo, now);
    if (!repo) return [];
    const note = noteOf(tx, hook, now);
    const [fresh] = await tx`
      insert into work_repo_delivery (repo_id, digest, at)
      values (${hook.id}, ${createHash("sha256").update(body).digest("hex")}, ${now}::bigint)
      on conflict do nothing returning 1 as yes
    `;
    if (!fresh) return [];
    await note("");
    await tx`
      update work_repo set remote_id = ${read.repo.id}, repo = ${read.repo.name} where id = ${hook.id}
    `;
    const codes = new Set(
      (
        await tx<{ code: string }>`
        select code from project_code where project_id = ${hook.projectId}
      `
      ).map((one) => one.code),
    );
    const told = new Map<string, Set<CodeEvent>>();
    for (const one of read.news) {
      if (one.tag && repo.releases) {
        const problem = await publish(tx, hook, repo.created_by, one.tag);
        if (problem) await note(problem);
      }
      for (const packageId of await namedIn(tx, hook, codes, one)) {
        const event = await keep(tx, hook, repo.base_url, packageId, one, now);
        if (event === undefined) continue;
        const events = told.get(packageId) ?? new Set();
        told.set(packageId, events);
        if (event) events.add(event);
      }
    }
    for (const [packageId, events] of told)
      for (const event of events)
        await tx`
          insert into work_event (project_id, package_id, kind, fields, key, at, run_after)
          select ${hook.projectId}, ${packageId}, 'code', array[${event}::text],
            ${`code:${randomUUID()}`}, ${now}::bigint, ${now}::bigint
          where exists (select 1 from work_rule r
            join work_rule_version v on v.rule_id = r.id and v.number = r.number
            where r.project_id = ${hook.projectId} and r.state = 'on'
              and v.definition -> 'trigger' ->> 'on' = 'code')
        `;
    return [...told.keys()];
  });
}

/** The packages of this project that it names, or that go with its commit, its branch or its version. */
async function namedIn(
  tx: Sql,
  hook: Hook,
  codes: ReadonlySet<string>,
  one: CodeNews,
): Promise<string[]> {
  const numbers = refsIn(one.texts.join("\n"), codes, MAX_REFS).map((ref) => ref.number);
  const sha = /^[0-9a-f]{7,64}$/.test(one.sha ?? "") ? `${one.sha}%` : null;
  const rows = await tx<{ id: string }>`
    select w.id from work_package w
    where w.project_id = ${hook.projectId} and w.deleted_at is null and (
      w.number = any(${numbers}::bigint[])
      or w.id in (select c.package_id from work_code c where c.repo_id = ${hook.id} and (
        (c.kind = 'commit' and c.key like ${sha}::text)
        or (c.kind = 'branch' and c.key = ${one.branch || null}::text)))
      or w.target_version_id in (select v.id from project_version v
        where v.project_id = ${hook.projectId} and ${one.tag ?? null}::text is not null
          and regexp_replace(lower(trim(v.name)), '^v(?=[0-9])', '')
            = regexp_replace(lower(trim(${one.tag ?? null}::text)), '^v(?=[0-9])', '')))
    order by w.number limit 200
  `;
  return rows.map((row) => row.id);
}

/** Undefined: it was known. Otherwise what a rule may wait for, if it is something. */
async function keep(
  tx: Sql,
  hook: Hook,
  baseUrl: string,
  packageId: string,
  one: CodeNews,
  now: number,
): Promise<CodeEvent | null | undefined> {
  const at = Math.min(one.at ?? now, now);
  // Only there: an address in what came does not take anybody somewhere else.
  const url = one.url.startsWith(`${baseUrl}/`) && one.url.length <= 1000 ? one.url : "";
  const [was] = await tx<{ id: number; state: string; at: number; title: string }>`
    select id, state, at, title from work_code where package_id = ${packageId}
      and repo_id = ${hook.id} and kind = ${one.kind} and key = ${one.key} for update
  `;
  // They may come out of order, and a commit does not change.
  if (was && (one.kind === "commit" || Number(was.at) > at)) return undefined;
  const state = was && one.soft ? was.state : one.state;
  if (was)
    await tx`
      update work_code set title = ${one.title}, url = ${url}, state = ${state}, at = ${at}::bigint
      where id = ${was.id}
    `;
  else
    await tx`
      insert into work_code (package_id, repo_id, kind, key, title, url, state, at)
      values (${packageId}, ${hook.id}, ${one.kind}, ${one.key}, ${one.title}, ${url}, ${state},
        ${at}::bigint)
    `;
  if (was?.state === state) return was.title === one.title ? undefined : null;
  const event = eventOf(one.kind, state);
  if (event && one.kind !== "commit" && one.kind !== "branch")
    await writeChange(
      tx,
      hook.projectId,
      { id: null, name: hook.provider === "github" ? "GitHub" : "GitLab", via: "git" },
      "code",
      [
        { field: "code", to: event },
        { field: "title", to: one.title },
      ],
      { packageId },
    );
  return event;
}

/** Why the version of that name was not given as released; empty: it was, or there is none open. */
async function publish(tx: Sql, hook: Hook, personId: string | null, tag: string): Promise<string> {
  const versions = await tx<{ id: string; name: string; due: string | null }>`
    select id, name, due_date::text as due from project_version
    where project_id = ${hook.projectId} and state = 'open'
  `;
  const version = versions.find((one) => sameVersion(tag, one.name));
  if (!version) return "";
  const lost = "Quien pidió publicar las versiones ya no dirige el proyecto.";
  if (!personId) return lost;
  try {
    await writeVersion(
      tx,
      {
        id: personId,
        name: hook.provider === "github" ? "GitHub" : "GitLab",
        loginName: "",
        passes: false,
        creates: false,
        configures: false,
        seesLoad: false,
        keepsCalendars: false,
        via: "git",
      },
      {
        projectId: hook.projectId,
        id: version.id,
        name: version.name,
        state: "released",
        dueDate: version.due,
      },
    );
    return "";
  } catch (error) {
    if (error instanceof ProjectError) return lost;
    throw error;
  }
}

const KEEP_MS = 30 * 86_400_000;
export async function sweepDeliveries(sql: Sql, now = Date.now()): Promise<void> {
  await sql`delete from work_repo_delivery where at < ${now - KEEP_MS}::bigint`;
}

// ── What a package has ───────────────────────────────────────────────────────

export type CodeListed = {
  id: number;
  kind: CodeKind;
  key: string;
  title: string;
  url: string;
  state: string;
  at: number;
  provider: Provider;
  repo: string;
};
const MOST_LISTED = 200;

export async function readCode(
  sql: Sql,
  actor: Pick<Actor, "id">,
  packageId: string,
): Promise<CodeListed[]> {
  const [row] = await sql<{ id: string; project_id: string; reserved: boolean }>`
    select id, project_id, reserved from work_package where id = ${packageId}
  `;
  if (!row) throw new ProjectError("Ese paquete no existe o no puedes verlo.", "missing");
  await requireLevel(sql, actor.id, row.project_id, LEVEL.read);
  await requireSeen(sql, actor, row);
  const rows = await sql<CodeListed>`
    select c.id, c.kind, c.key, c.title, c.url, c.state, c.at, r.provider, r.repo
    from work_code c join work_repo r on r.id = c.repo_id
    where c.package_id = ${packageId} order by c.at desc, c.id desc limit ${MOST_LISTED}
  `;
  return rows.map((one) => ({ ...one, id: Number(one.id), at: Number(one.at) }));
}
