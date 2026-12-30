import { z } from "zod";
import { nameWords } from "../domain/people.ts";
import type { Sql } from "@/lib/db";
import { sightOf } from "./guests.ts";

/**
 * People searched and read a page at a time, for the administration: an installation may have a
 * million. Workspace accounts are nobody's, and never come out.
 */

/** How many rows of a list one answer carries. */
export const PAGE = 100;

/** What a page of a list is asked for: a piece of a name, and which page. */
export const pageQuery = z.object({
  query: z.string().max(120).default(""),
  page: z.number().int().min(0).max(1_000_000).default(0),
});
export type PageQuery = z.output<typeof pageQuery>;

/** Up to this many matches are looked up by themselves; more, while walking the names in order. */
const FEW = 10_000;

/** A condition on `u`; its values go through `param`, which gives back their placeholder. */
type Condition = (param: (value: unknown) => string) => string;

const NOT_WORKSPACE: Condition = () => `u.id not in (select owner_id from workspace)`;

/** `text` in lower case as a pattern that finds it anywhere. */
export const containing = (text: string) =>
  `%${text
    .trim()
    .toLowerCase()
    .replace(/[\\%_]/g, "\\$&")}%`;

/** Those whose name or login has every word of `query`, in any order; everybody when it is empty. */
const named = async (sql: Sql, query: string): Promise<Condition[]> =>
  (await Promise.all(nameWords(query).map((word) => withWord(sql, word)))).flat();

async function withWord(sql: Sql, word: string): Promise<Condition[]> {
  const like = containing(word);
  const found = await sql.query<{ id: string }>(
    `(select id from "user" where people_key(name) like $1 limit ${FEW + 1})
     union
     (select user_id from app_user_role where people_key(login_name) like $1 limit ${FEW + 1})
     union
     (select user_id from app_admin where people_key(login_name) like $1)`,
    [like],
  );
  if (found.length <= FEW) {
    const ids = found.map((row) => row.id).join("\n");
    return [(param) => `u.id = any(string_to_array(${param(ids)}, E'\\n'))`];
  }
  return [
    (param) => {
      const text = param(like);
      return `(people_key(u.name) like ${text}
        or exists (select 1 from app_user_role r where r.user_id = u.id and people_key(r.login_name) like ${text})
        or exists (select 1 from app_admin a where a.user_id = u.id and people_key(a.login_name) like ${text}))`;
    },
  ];
}

function where(conditions: Condition[]): { text: string; values: unknown[] } {
  const values: unknown[] = [];
  const param = (value: unknown) => `$${values.push(value)}`;
  const text = [NOT_WORKSPACE, ...conditions].map((condition) => condition(param)).join(" and ");
  return { text, values };
}

/** Ids by name, from `offset` on. */
async function idsOf(
  sql: Sql,
  conditions: Condition[],
  limit: number,
  offset: number,
): Promise<string[]> {
  const { text, values } = where(conditions);
  const rows = await sql.query<{ id: string }>(
    `select u.id from "user" u where ${text}
     order by u.name, u.id limit ${limit} offset ${offset}`,
    values,
  );
  return rows.map((row) => row.id);
}

export type IdPage = { ids: string[]; more: boolean };

const pageOf = (ids: string[]): IdPage => ({ ids: ids.slice(0, PAGE), more: ids.length > PAGE });

/** A page of everybody, or of the direct members of some organizations, by name. */
export async function peoplePage(
  sql: Sql,
  { query, page }: PageQuery,
  orgIds: readonly string[] | null = null,
): Promise<IdPage> {
  const conditions = await named(sql, query);
  if (orgIds)
    conditions.push(
      (param) => `u.id in (select user_id from app_org_member
        where org_id = any(string_to_array(${param(orgIds.join("\n"))}, E'\\n')))`,
    );
  return pageOf(await idsOf(sql, conditions, PAGE + 1, page * PAGE));
}

/** A page of everybody with the direct members of an organization first, each part by name. */
export async function peopleMembersFirst(
  sql: Sql,
  orgId: string,
  { query, page }: PageQuery,
): Promise<IdPage> {
  const match = await named(sql, query);
  const members = (param: (value: unknown) => string) =>
    `(select user_id from app_org_member where org_id = ${param(orgId)})`;
  const inside: Condition[] = [(param) => `u.id in ${members(param)}`, ...match];
  const outside: Condition[] = [(param) => `u.id not in ${members(param)}`, ...match];
  const { text, values } = where(inside);
  const [count] = await sql.query<{ n: unknown }>(
    `select count(*)::int as n from "user" u where ${text}`,
    values,
  );
  const total = Number(count?.n ?? 0);
  const offset = page * PAGE;
  const ids = offset < total ? await idsOf(sql, inside, PAGE + 1, offset) : [];
  if (ids.length <= PAGE)
    ids.push(...(await idsOf(sql, outside, PAGE + 1 - ids.length, Math.max(0, offset - total))));
  return pageOf(ids);
}

/** The first members of an organization or of those below it, but for some. */
export async function peopleBelow(
  sql: Sql,
  orgId: string,
  query: string,
  except: readonly string[],
): Promise<string[]> {
  return idsOf(
    sql,
    [
      (param) => `u.id in (
        with recursive tree(id) as (
          select id from app_org where id = ${param(orgId)}
          union
          select c.id from app_org c join tree t on c.parent_id = t.id
        )
        select m.user_id from app_org_member m join tree t on t.id = m.org_id)`,
      (param) => `u.id <> all(string_to_array(${param(except.join("\n"))}, E'\\n'))`,
      ...(await named(sql, query)),
    ],
    PAGE,
    0,
  );
}

/** The module a permission is of, when people without it are not to be found. */
const OF: Record<string, string> = { "chat.use": "chat", "calls.use": "videollamadas" };

/** The first people whose role has a permission, but for whoever asks, who may find them. */
export async function peopleAllowed(
  sql: Sql,
  permission: string,
  query: string,
  asker: string,
  /** Those of a role without it instead. */
  without = false,
): Promise<string[]> {
  const sight = await sightOf(sql, asker);
  return idsOf(
    sql,
    [
      (param) => `${without ? "not " : ""}(exists (
          select 1 from app_user_role r join app_role_permission p on p.role_id = r.role_id
          where r.user_id = u.id and p.permission_key = ${param(permission)})
        or exists (select 1 from app_admin a where a.user_id = u.id))`,
      // Whoever is put in a project has the projects by that.
      ...(OF[permission]
        ? [(param: (value: unknown) => string) => `module_open(${param(OF[permission])}, u.id)`]
        : []),
      (param) => `u.id <> ${param(asker)}`,
      ...(sight
        ? [
            (param: (value: unknown) => string) =>
              `u.id = any(string_to_array(${param([...sight.people].join("\n"))}, E'\\n'))`,
          ]
        : []),
      ...(await named(sql, query)),
    ],
    PAGE,
    0,
  );
}

/** Name and login of some people, in the order given. */
export async function peopleNames(
  sql: Sql,
  ids: readonly string[],
): Promise<{ id: string; name: string; loginName: string }[]> {
  if (!ids.length) return [];
  const rows = await sql<{ id: string; name: string | null; login: string | null }>`
    select u.id, u.name, coalesce(r.login_name, a.login_name) as login from "user" u
    left join app_user_role r on r.user_id = u.id
    left join app_admin a on a.user_id = u.id
    where u.id = any(string_to_array(${ids.join("\n")}, E'\\n'))
  `;
  return inOrder(ids, rows).map((row) => ({
    id: row.id,
    name: row.name?.trim() || row.login || "",
    loginName: row.login ?? "",
  }));
}

/** Rows read by id, back in the order of `ids`. */
export function inOrder<T extends { id: string }>(ids: readonly string[], rows: readonly T[]): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}
