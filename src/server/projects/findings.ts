import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  atLeast,
  SEVERITIES,
  type FindingDetail,
  type Least,
  type Report,
  type Severity,
} from "@/domain/projects/findings";
import { formatRef } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import {
  holdOpenProject,
  holdProject,
  LEVEL,
  levelIn,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "./access.ts";
import { cleanName } from "./catalog.ts";
import { createPackage, requireSeen } from "./packages.ts";

/**
 * What the security and monitoring tools find (docs/PROJECTS-ENGINE.md, 6.8). A finding is one
 * however many times it is seen. That it is no longer seen is said, and nothing is closed by it. It
 * is read by who manages the project and by who sees its package, which is born reserved.
 */

/** Packages that one report makes at most; the rest are made by hand from the list. */
export const MOST_MADE = 50;
const MOST_SOURCES = 30;
const MOST_LISTED = 500;

export type SourceListed = {
  id: string;
  kind: "report" | "repo";
  name: string;
  typeId: string;
  least: Least;
  state: "on" | "off";
  lastAt: number | null;
  problem: string;
};
export type FindingListed = {
  id: string;
  tool: string;
  target: string;
  title: string;
  severity: Severity;
  url: string;
  detail: FindingDetail;
  firstAt: number;
  lastAt: number;
  goneAt: number | null;
  goneWhy: string;
  package: { ref: string; title: string; closed: boolean } | null;
};

const FINDING = `select f.id, f.tool, f.target, f.title, f.severity, f.url, f.detail, f.first_at,
    f.last_at, f.gone_at, f.gone_why, w.number, w.title as package_title,
    w.closed_at is not null as closed, c.code
  from work_finding f
  left join work_package w on w.id = f.package_id and w.deleted_at is null
  left join project_code c on c.project_id = w.project_id and c.current`;
type Row = {
  id: string;
  tool: string;
  target: string;
  title: string;
  severity: Severity;
  url: string;
  detail: FindingDetail;
  first_at: number;
  last_at: number;
  gone_at: number | null;
  gone_why: string;
  number: number | null;
  package_title: string | null;
  closed: boolean;
  code: string | null;
};
const listed = (row: Row): FindingListed => ({
  id: row.id,
  tool: row.tool,
  target: row.target,
  title: row.title,
  severity: row.severity,
  url: row.url,
  detail: row.detail,
  firstAt: Number(row.first_at),
  lastAt: Number(row.last_at),
  goneAt: row.gone_at === null ? null : Number(row.gone_at),
  goneWhy: row.gone_why,
  package:
    row.number === null
      ? null
      : {
          ref: formatRef(row.code!, Number(row.number)),
          title: row.package_title!,
          closed: row.closed,
        },
});

export async function readFindings(sql: Sql, actor: Actor, projectId: string) {
  await requireLevel(sql, actor.id, projectId, LEVEL.manage);
  const [sources, rows, repos, types] = await Promise.all([
    sql<Omit<SourceListed, "lastAt"> & { last_at: number | null }>`
      select id, kind, name, type_id as "typeId", least, state, last_at, problem
      from work_finding_source where project_id = ${projectId} order by lower(name), id
    `,
    // What is still seen first, and of it the gravest.
    sql.query<Row>(
      `${FINDING} where f.project_id = $1 order by f.gone_at is not null,
         array_position(array['critical', 'high', 'medium', 'low'], f.severity), f.last_at desc, f.id
       limit $2`,
      [projectId, MOST_LISTED],
    ),
    sql<{ id: string; name: string }>`
      select r.id, r.repo as name from work_repo r where r.project_id = ${projectId}
        and r.provider = 'github'
        and not exists (select 1 from work_finding_source s where s.repo_id = r.id)
      order by lower(r.repo)
    `,
    sql<{ id: string; name: string }>`
      select t.id, t.name from project_type u join work_type t on t.id = u.type_id
      where u.project_id = ${projectId} and not t.archived and t.planning = 'work'
      order by t.issue desc, t.position, t.id
    `,
  ]);
  return {
    sources: sources.map(({ last_at, ...one }) => ({
      ...one,
      lastAt: last_at === null ? null : Number(last_at),
    })),
    findings: rows.map(listed),
    repos,
    types,
  };
}

/** Those of a package, for whoever sees it. */
export async function findingsOf(
  sql: Sql,
  actor: Pick<Actor, "id">,
  packageId: string,
): Promise<FindingListed[]> {
  const [row] = await sql<{ id: string; project_id: string; reserved: boolean }>`
    select id, project_id, reserved from work_package where id = ${packageId}
  `;
  if (!row) throw new ProjectError("Ese paquete no existe o no puedes verlo.", "missing");
  await requireLevel(sql, actor.id, row.project_id, LEVEL.read);
  await requireSeen(sql, actor, row);
  return (
    await sql.query<Row>(`${FINDING} where f.package_id = $1 order by f.last_at desc limit 50`, [
      packageId,
    ])
  ).map(listed);
}

// ── Where they come from ─────────────────────────────────────────────────────

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export type SourceInput = {
  projectId: string;
  id?: string;
  name: string;
  /** Only when it is made: the alerts of this repository, and not reports. */
  repoId: string | null;
  typeId: string;
  least: Least;
};

/** With its token once, when it is one for reports and it is made. */
export function saveSource(
  sql: Sql,
  actor: Actor,
  input: SourceInput,
): Promise<{ id: string; token: string | null }> {
  const name = cleanName(input.name);
  return sql.transaction(async (tx) => {
    await holdOpenProject(tx, input.projectId);
    await requireLevel(tx, actor.id, input.projectId, LEVEL.manage);
    const [type] = await tx`
      select 1 from project_type where project_id = ${input.projectId} and type_id = ${input.typeId}
    `;
    if (!type) throw new ProjectError("Ese tipo no se usa en este proyecto.");
    const changed = (kind: string) =>
      writeChange(tx, input.projectId, actor, kind, [{ field: "name", to: name }]);
    if (input.id) {
      // Who saves it answers for the packages it makes.
      const [saved] = await tx`
        update work_finding_source set name = ${name}, type_id = ${input.typeId},
          least = ${input.least}, created_by = ${actor.id}, problem = ''
        where id = ${input.id} and project_id = ${input.projectId} returning id
      `;
      if (!saved) throw new ProjectError("Ese analizador ya no existe.", "missing");
      await changed("source-saved");
      return { id: input.id, token: null };
    }
    const [{ n }] = await tx<{ n: number }>`
      select count(*)::int as n from work_finding_source where project_id = ${input.projectId}
    `;
    if (Number(n) >= MOST_SOURCES) throw new ProjectError("Hay como mucho 30 analizadores.");
    if (input.repoId) {
      const [repo] = await tx`
        select 1 from work_repo where id = ${input.repoId} and project_id = ${input.projectId}
          and provider = 'github'
          and not exists (select 1 from work_finding_source where repo_id = ${input.repoId})
      `;
      if (!repo) throw new ProjectError("Ese repositorio no está enlazado, o ya tiene uno.");
    }
    const id = randomUUID();
    const token = input.repoId ? null : `gff_${randomBytes(32).toString("base64url")}`;
    await tx`
      insert into work_finding_source (id, project_id, kind, repo_id, name, token_hash, type_id, least,
        created_by, created_at)
      values (${id}, ${input.projectId}, ${input.repoId ? "repo" : "report"}, ${input.repoId}, ${name},
        ${token ? digest(token) : ""}, ${input.typeId}, ${input.least}, ${actor.id},
        ${Date.now()}::bigint)
    `;
    await changed("source-saved");
    return { id, token };
  });
}

export function changeSource(
  sql: Sql,
  actor: Actor,
  id: string,
  what: "on" | "off" | "remove" | "token",
): Promise<{ token: string | null }> {
  return sql.transaction(async (tx) => {
    const gone = () => new ProjectError("Ese analizador ya no existe.", "missing");
    const [place] = await tx<{ project_id: string }>`
      select project_id from work_finding_source where id = ${id}
    `;
    if (!place) throw gone();
    if (what === "off" || what === "remove") await holdProject(tx, place.project_id);
    else await holdOpenProject(tx, place.project_id);
    await requireLevel(tx, actor.id, place.project_id, LEVEL.manage);
    const token = what === "token" ? `gff_${randomBytes(32).toString("base64url")}` : null;
    const [row] =
      what === "remove"
        ? await tx<{ name: string }>`
            delete from work_finding_source where id = ${id} returning name`
        : token
          ? await tx<{ name: string }>`
              update work_finding_source set token_hash = ${digest(token)}
              where id = ${id} and kind = 'report' returning name`
          : await tx<{ name: string }>`
              update work_finding_source set state = ${what}, problem = ''
              where id = ${id} returning name`;
    if (!row) throw gone();
    await writeChange(
      tx,
      place.project_id,
      actor,
      what === "remove" ? "source-removed" : "source-saved",
      [{ field: "name", to: row.name }],
    );
    return { token };
  });
}

// ── What comes ───────────────────────────────────────────────────────────────

type Source = {
  id: string;
  projectId: string;
  name: string;
  typeId: string;
  least: Least;
  by: string | null;
};
type SourceRow = {
  id: string;
  project_id: string;
  name: string;
  token_hash: string;
  type_id: string;
  least: Least;
  created_by: string | null;
};
const sourceOf = (row: SourceRow): Source => ({
  id: row.id,
  projectId: row.project_id,
  name: row.name,
  typeId: row.type_id,
  least: row.least,
  by: row.created_by,
});

/** The source an address names, if the token is its own; null is all that is said otherwise. */
export async function openSource(sql: Sql, id: string, token: string): Promise<Source | null> {
  const [row] = await sql<SourceRow>`
    select s.id, s.project_id, s.name, s.token_hash, s.type_id, s.least, s.created_by
    from work_finding_source s join project p on p.id = s.project_id
    where s.id = ${id} and s.kind = 'report' and s.state = 'on' and p.archived_at is null
  `;
  const given = Buffer.from(digest(token));
  const kept = Buffer.from(row?.token_hash || digest(randomUUID()));
  return given.length === kept.length && timingSafeEqual(given, kept) && row ? sourceOf(row) : null;
}

export async function sourceOfRepo(sql: Sql, repoId: string): Promise<Source | null> {
  const [row] = await sql<SourceRow>`
    select id, project_id, name, token_hash, type_id, least, created_by from work_finding_source
    where repo_id = ${repoId} and state = 'on'
  `;
  return row ? sourceOf(row) : null;
}

type Before = {
  id: string;
  key: string;
  here: boolean;
  severity: Severity;
  package_id: string | null;
  made_at: number | null;
  last_at: number;
  gone_at: number | null;
};

export type Taken = {
  found: number;
  fresh: number;
  gone: number;
  back: number;
  made: number;
  /** Packages where something changed. */
  packages: string[];
};

/** Keep what a report says. Its packages go apart, one by one: one that fails takes no other. */
export async function takeReport(sql: Sql, source: Source, report: Report): Promise<Taken> {
  const now = Date.now();
  const actor: Actor = {
    id: source.by ?? "",
    name: report.tool,
    loginName: "",
    passes: false,
    creates: false,
    configures: false,
    seesLoad: false,
    keepsCalendars: false,
    via: "api",
  };
  const taken: Taken = {
    found: report.findings.length,
    fresh: 0,
    gone: 0,
    back: 0,
    made: 0,
    packages: [],
  };
  const toMake: { id: string; severity: Severity }[] = [];
  await sql.transaction(async (tx) => {
    await holdOpenProject(tx, source.projectId);
    await tx`select 1 from work_finding_source where id = ${source.id} for update`;
    const findings = report.findings.map((one) => ({ ...one, key: digest(one.key) }));
    const keys = findings.map((one) => one.key);
    // Those of the same target; and by its key, one that comes now with another name for it.
    const before = await tx<Before>`
      select id, key, tool = ${report.tool} and target = ${report.target} as here, severity,
        package_id, made_at, last_at, gone_at
      from work_finding where source_id = ${source.id}
        and ((tool = ${report.tool} and target = ${report.target}) or key = any(${keys}::text[]))
    `;
    const known = new Map(before.map((one) => [one.key, one]));
    const told = (packageId: string, kind: string) => {
      taken.packages.push(packageId);
      return writeChange(tx, source.projectId, { ...actor, id: null }, kind, [], { packageId });
    };
    const rows: Record<string, unknown>[] = [];
    for (const one of findings) {
      const at = Math.min(one.at ?? now, now);
      const was = known.get(one.key);
      const gone = one.gone !== undefined;
      // Over before anybody here knew of it; or it comes late.
      if (was ? one.at != null && Number(was.last_at) > at : gone) continue;
      const id = was?.id ?? randomUUID();
      rows.push({
        id,
        key: one.key,
        severity: one.severity,
        title: one.title,
        url: one.url,
        detail: one.detail,
        at,
        gone_at: gone ? Number(was?.gone_at ?? at) : null,
        gone_why: one.gone ?? "",
      });
      if (!was) taken.fresh += 1;
      else if (gone && was.gone_at === null) {
        taken.gone += 1;
        if (was.package_id) await told(was.package_id, "finding-gone");
      } else if (!gone && was.gone_at !== null) {
        taken.back += 1;
        if (was.package_id) await told(was.package_id, "finding-back");
      }
      // Also one that was here without it: it is graver now, or it could not be made then.
      if (!gone && !was?.made_at && atLeast(one.severity, source.least))
        toMake.push({ id, severity: one.severity });
    }
    await tx`
      insert into work_finding (id, project_id, source_id, tool, target, key, severity, title, url,
        detail, first_at, last_at, gone_at, gone_why)
      select id, ${source.projectId}, ${source.id}, ${report.tool}, ${report.target}, key, severity,
        title, url, detail, at, at, gone_at, gone_why
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as r(id text, key text, severity text,
        title text, url text, detail jsonb, at bigint, gone_at bigint, gone_why text)
      on conflict (source_id, key) do update set tool = excluded.tool, target = excluded.target,
        severity = excluded.severity, title = excluded.title, url = excluded.url,
        detail = excluded.detail, last_at = excluded.last_at, gone_at = excluded.gone_at,
        gone_why = excluded.gone_why
    `;
    if (report.whole) {
      const seen = new Set(keys);
      const missing = before.filter(
        (one) => one.here && one.gone_at === null && !seen.has(one.key),
      );
      await tx`
        update work_finding set gone_at = ${now}::bigint, gone_why = ''
        where id = any(${missing.map((one) => one.id)}::text[])
      `;
      taken.gone += missing.length;
      for (const one of missing) if (one.package_id) await told(one.package_id, "finding-gone");
    }
    await tx`
      update work_finding_source set last_at = ${now}::bigint, problem = '' where id = ${source.id}
    `;
  });
  toMake.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
  const problem = async (said: string) => {
    await sql`update work_finding_source set problem = ${said} where id = ${source.id}`;
  };
  if (!toMake.length) return taken;
  if (!source.by || (await levelIn(sql, source.by, source.projectId)) < LEVEL.manage) {
    await problem(
      "Quien lo puso ya no dirige el proyecto: guárdalo de nuevo para que cree paquetes.",
    );
    return taken;
  }
  for (const one of toMake.slice(0, MOST_MADE))
    try {
      const made = await packageFor(sql, actor, one.id, source.typeId);
      if (!made) continue;
      taken.made += 1;
      taken.packages.push(made.id);
    } catch (error) {
      if (!(error instanceof ProjectError)) throw error;
      await problem(error.message);
      return taken;
    }
  if (toMake.length > MOST_MADE)
    await problem("Llegaron demasiados a la vez: hay hallazgos sin paquete en la lista.");
  return taken;
}

/** Its package, reserved, with who asks as its author; null, when it has one or had it. */
function packageFor(
  sql: Sql,
  actor: Actor,
  findingId: string,
  typeId: string,
  again = false,
): Promise<{ id: string; ref: string } | null> {
  return sql.transaction(async (tx) => {
    const [place] = await tx<{ project_id: string }>`
      select project_id from work_finding where id = ${findingId}
    `;
    if (!place) return null;
    await holdOpenProject(tx, place.project_id);
    const [row] = await tx<{
      title: string;
      target: string;
      severity: Severity;
      detail: FindingDetail;
      made_at: number | null;
      live: boolean;
    }>`
      select f.title, f.target, f.severity, f.detail, f.made_at,
        exists (select 1 from work_package w where w.id = f.package_id and w.deleted_at is null) as live
      from work_finding f where f.id = ${findingId} for update of f
    `;
    if (!row || row.live || (row.made_at !== null && !again)) return null;
    const [grave] = await tx<{ id: string }>`
      select id from work_choice where id = ${`severity-${row.severity}`} and not archived
    `;
    const made = await createPackage(tx, actor, {
      projectId: place.project_id,
      typeId,
      title: `${row.title} (${row.target})`.slice(0, 200),
      description: row.detail.text ?? "",
      severityId: grave?.id ?? null,
      reserved: true,
    });
    await tx`
      update work_finding set package_id = ${made.id}, made_at = ${Date.now()}::bigint
      where id = ${findingId}
    `;
    return made;
  });
}

/** By hand, from the list: also of one whose package was deleted. */
export async function makeFinding(
  sql: Sql,
  actor: Actor,
  findingId: string,
): Promise<{ id: string; ref: string; projectId: string }> {
  const [row] = await sql<{ project_id: string; type_id: string }>`
    select f.project_id, s.type_id from work_finding f
    join work_finding_source s on s.id = f.source_id where f.id = ${findingId}
  `;
  if (!row) throw new ProjectError("Ese hallazgo ya no existe.", "missing");
  await requireLevel(sql, actor.id, row.project_id, LEVEL.manage);
  const made = await packageFor(sql, actor, findingId, row.type_id, true);
  if (!made) throw new ProjectError("Ese hallazgo ya tiene un paquete.", "conflict");
  return { ...made, projectId: row.project_id };
}

const KEEP_MS = 180 * 86_400_000;
/** Those that nobody sees since long and never had a package. */
export async function sweepFindings(sql: Sql, now = Date.now()): Promise<void> {
  await sql`delete from work_finding where made_at is null and gone_at < ${now - KEEP_MS}::bigint`;
}
