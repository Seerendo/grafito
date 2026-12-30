import type { Sql } from "@/lib/db";
import { withPaths } from "@/domain/orgs";
import { expiryAt } from "@/domain/access-window";
import type { MemberAccess } from "@/domain/share";
import { appDocument } from "@/server/app";
import { appLinkState, publishApp, unpublishApp } from "@/server/app-link";
import { BLOCKED, linkAllowed } from "@/server/classification";
import { deliverNotice } from "@/server/notify";
import { maySharePast } from "@/server/share-access";
import { VaultError } from "@/server/vault";
import { listOrgs } from "@/server/orgs";
import { peopleBelow, peopleNames } from "@/server/people";
import { isSystemAdmin } from "@/server/profile";
import {
  isWorkspaceRoot,
  ownerShares,
  revokeShareSubject,
  runWorkspaceOwner,
  setGrantAccess,
  shareCandidates,
  writeShare,
} from "@/server/share";
import {
  administeredOrgs,
  orgShareMembers,
  orgShares,
  publicFoldersAbove,
  publishBranch,
  setOrgShareDefault,
  setOrgShareMember,
  setPublicExclusion,
} from "@/server/share-admin";
import type { ShareTargetOf, ToolResult } from "./corpus.ts";
import { MODULE_OFF, moduleOnFor } from "@/server/switches";

/**
 * Who sees a document or folder, changed over MCP as the sharing window changes it: people and
 * organizations with their permission, a public link (with everything inside a folder, if
 * asked), and what an organization's administrator gives its people. The owner changes their
 * own; whoever runs a workspace changes the workspace's.
 */

type Level = "read" | "edit" | "admin";
type Ctx = { sql: Sql; userId: string; actorName: string };

const LEVEL_NAMES: Record<MemberAccess, string> = {
  none: "sin acceso",
  read: "lectura",
  edit: "edición",
  admin: "administrador",
};

function fail(label: string, error: string, more: Record<string, unknown> = {}): ToolResult {
  return { result: { error, ...more }, event: { label, ok: false } };
}

function publicLink(token: string | null, path: "p" | "a" = "p"): string | null {
  if (!token) return null;
  const origin = (process.env.BETTER_AUTH_URL?.trim() || "").replace(/\/+$/, "");
  return `${origin}/${path}/${token}`;
}

/** Whose item it is to share: the person's own, or the workspace's they run. */
async function ownerOf(ctx: Ctx, target: ShareTargetOf): Promise<string | null> {
  if (!target.shareId) return target.ownerId === ctx.userId ? ctx.userId : null;
  const owner = await runWorkspaceOwner(ctx.sql, ctx.userId, target.shareId);
  if (owner !== target.ownerId) return null;
  return (await isWorkspaceRoot(ctx.sql, owner, target)) ? null : owner;
}

const NOT_THEIRS =
  "Solo quien es dueño, o administra el espacio de trabajo donde está, cambia quién lo ve.";

type Subject = { kind: "user" | "org"; id: string; name: string };

/** A person (name or login) or an organization (name or path) to share with. */
async function findSubject(
  ctx: Ctx,
  to: string,
  only: "user" | "org" | null,
  /** Also people of other instances. */
  outside: boolean,
): Promise<{ subject: Subject } | { error: string; choices?: string[] }> {
  const key = to.trim().toLowerCase();
  if (!key) return { error: "Di con quién: una persona o una organización." };
  const orgs =
    only === "user"
      ? []
      : withPaths(await listOrgs(ctx.sql)).map((org) => ({
          kind: "org" as const,
          id: org.id,
          name: org.path,
          keys: [org.name.toLowerCase(), org.path.toLowerCase(), org.id.toLowerCase()],
        }));
  const people =
    only === "org"
      ? []
      : (await shareCandidates(ctx.sql, ctx.userId, to, [], outside)).map((person) => ({
          kind: "user" as const,
          id: person.id,
          name: person.loginName ? `${person.name} (${person.loginName})` : person.name,
          keys: [
            person.name.toLowerCase(),
            person.loginName.toLowerCase(),
            person.id.toLowerCase(),
          ],
        }));
  const all = [...orgs, ...people];
  const exact = all.filter((one) => one.keys.includes(key));
  const near = exact.length ? exact : all.filter((one) => one.keys.some((k) => k.includes(key)));
  const [first] = near;
  if (near.length === 1 && first)
    return { subject: { kind: first.kind, id: first.id, name: first.name } };
  if (near.length === 0)
    return { error: "No encontré a nadie ni ninguna organización con ese nombre." };
  return {
    error: "Hay varios. Di cuál con su nombre completo o su usuario:",
    choices: near
      .slice(0, 15)
      .map((one) => `${one.kind === "org" ? "organización" : "persona"}: ${one.name}`),
  };
}

/** Who sees it now: people and organizations with their permission, and its links. */
async function sharingOf(sql: Sql, ownerId: string, target: ShareTargetOf) {
  const row = (await ownerShares(sql, ownerId)).find(
    (share) => share.kind === target.kind && share.targetId === target.targetId,
  );
  const people = row
    ? await sql<{ name: string | null; login: string | null; access: string | null }>`
        select u.name, coalesce(m.login_name, a.login_name) as login, coalesce(g.access, s.access) as access
        from share_grant g join share_item s on s.id = g.share_id join "user" u on u.id = g.user_id
        left join app_user_role m on m.user_id = g.user_id
        left join app_admin a on a.user_id = g.user_id
        where g.share_id = ${row.id} order by u.name
      `
    : [];
  const orgs = row
    ? await sql<{ name: string; access: string | null }>`
        select o.name, coalesce(g.access, s.access) as access
        from share_org_grant g join share_item s on s.id = g.share_id join app_org o on o.id = g.org_id
        where g.share_id = ${row.id} order by o.name
      `
    : [];
  const above = await publicFoldersAbove(sql, ownerId, target);
  return {
    kind: target.kind,
    id: target.targetId,
    title: target.title,
    place: target.place,
    visibility: row?.visibility ?? "private",
    people: people.map((person) => ({
      name: person.name?.trim() || person.login || "",
      login: person.login ?? "",
      access: LEVEL_NAMES[(person.access as Level) ?? "read"],
    })),
    organizations: orgs.map((org) => ({
      name: org.name,
      access: LEVEL_NAMES[(org.access as Level) ?? "read"],
    })),
    public_link: row?.visibility === "public" ? publicLink(row.publicToken) : null,
    ...(above.length
      ? {
          public_folders_above: above.map((folder) => ({
            folder: folder.title,
            shows_it: !folder.excluded,
          })),
        }
      : {}),
  };
}

export async function describeSharing(ctx: Ctx, target: ShareTargetOf): Promise<ToolResult> {
  const owner = await ownerOf(ctx, target);
  if (!owner) return fail("No leyó quién lo ve", NOT_THEIRS);
  return {
    result: await sharingOf(ctx.sql, owner, target),
    event: { label: `Leyó quién ve «${target.title}»`, ok: true },
  };
}

/** Everything the person shares (their own), for list_shares without an item. */
export async function ownSharing(ctx: Ctx): Promise<ToolResult> {
  const rows = await ownerShares(ctx.sql, ctx.userId);
  return {
    result: {
      shares: rows.slice(0, 100).map((row) => ({
        kind: row.kind,
        id: row.targetId,
        title: row.title,
        visibility: row.visibility,
        people: row.userIds.length,
        organizations: row.orgIds.length,
        public_link: row.visibility === "public" ? publicLink(row.publicToken) : null,
      })),
      ...(rows.length > 100 ? { more: rows.length - 100 } : {}),
    },
    event: { label: "Leyó lo que comparte", ok: true },
  };
}

/** Give a person or organization a permission on an item, change it, or (none) take it away. */
export async function setPermission(
  ctx: Ctx,
  target: ShareTargetOf,
  input: { to: string; only: "user" | "org" | null; access: MemberAccess },
): Promise<ToolResult> {
  const label = "No cambió el permiso";
  const owner = await ownerOf(ctx, target);
  if (!owner) return fail(label, NOT_THEIRS);
  if (input.access === "admin" && target.kind === "document")
    return fail(label, "Administrador solo se da en portafolios; para un documento, edición.");
  const outside = await maySharePast(ctx.sql, ctx.userId);
  // Whoever may not share with them can still take it away.
  const found = await findSubject(ctx, input.to, input.only, outside || input.access === "none");
  if ("error" in found)
    return fail(label, found.error, found.choices ? { choices: found.choices } : {});
  const { subject } = found;
  const current = (await ownerShares(ctx.sql, owner)).find(
    (share) => share.kind === target.kind && share.targetId === target.targetId,
  );
  if (input.access === "none") {
    const done = await revokeShareSubject(ctx.sql, owner, {
      kind: target.kind,
      targetId: target.targetId,
      subjectKind: subject.kind,
      subjectId: subject.id,
    });
    if (!done) return fail(label, `${subject.name} no tenía permiso propio en «${target.title}».`);
    return {
      result: await sharingOf(ctx.sql, owner, target),
      event: {
        label: `Quitó a ${subject.name} el permiso en «${target.title}»`,
        ok: true,
        changed: true,
      },
    };
  }
  if (current?.visibility === "public")
    return fail(
      label,
      "Tiene un enlace público: hazlo privado con set_visibility antes de compartirlo con personas u organizaciones.",
    );
  const written = await writeShare(ctx.sql, owner, {
    outside,
    kind: target.kind,
    targetId: target.targetId,
    title: target.title,
    visibility: "shared",
    access: current?.access ?? "read",
    userIds: [...(current?.userIds ?? []), ...(subject.kind === "user" ? [subject.id] : [])],
    orgIds: [...(current?.orgIds ?? []), ...(subject.kind === "org" ? [subject.id] : [])],
  }).catch((error: unknown) => {
    if (error instanceof VaultError) return error.message;
    throw error;
  });
  if (typeof written === "string") return fail(label, written);
  if (!written.shareId) return fail(label, "No se pudo compartir.");
  if (subject.kind === "user")
    await setGrantAccess(ctx.sql, written.shareId, subject.id, input.access);
  else
    await ctx.sql`
      update share_org_grant set access = ${input.access}
      where share_id = ${written.shareId} and org_id = ${subject.id}
    `;
  if (written.addedUserIds.length > 0 || written.addedOrgIds.length > 0)
    await deliverNotice(ctx.sql, {
      actorId: ctx.userId,
      actorName: ctx.actorName,
      title: target.title,
      path: `/shared/${written.shareId}`,
      userIds: written.addedUserIds,
      orgIds: written.addedOrgIds,
      kind: "share",
    }).catch(() => undefined);
  return {
    result: await sharingOf(ctx.sql, owner, target),
    event: {
      label: `Dio a ${subject.name} el permiso ${input.access} en «${target.title}»`,
      ok: true,
      changed: true,
    },
  };
}

/**
 * Public (a link anyone can open; for a folder, with everything inside it with a link of its
 * own if asked) or private (nobody but the owner; taken out of public folders above it too).
 */
export async function setVisibility(
  ctx: Ctx,
  target: ShareTargetOf,
  input: { visibility: "public" | "private"; replicate: boolean },
): Promise<ToolResult> {
  const label = "No cambió la visibilidad";
  const owner = await ownerOf(ctx, target);
  if (!owner) return fail(label, NOT_THEIRS);
  const current = (await ownerShares(ctx.sql, owner)).find(
    (share) => share.kind === target.kind && share.targetId === target.targetId,
  );
  if (input.visibility === "public") {
    if (!(await linkAllowed(ctx.sql, owner, target.kind, target.targetId)))
      return fail(label, BLOCKED.publicLink);
    await writeShare(ctx.sql, owner, {
      kind: target.kind,
      targetId: target.targetId,
      title: target.title,
      visibility: "public",
      access: "read",
      userIds: [],
      orgIds: [],
    });
    const branch =
      input.replicate && target.kind === "portfolio"
        ? await publishBranch(ctx.sql, owner, target.targetId, (item) =>
            linkAllowed(ctx.sql, owner, item.kind, item.targetId),
          )
        : null;
    return {
      result: {
        ...(await sharingOf(ctx.sql, owner, target)),
        ...(current && current.visibility === "shared"
          ? {
              note: "Quienes lo tenían compartido ya no tienen permiso propio: ahora lo abre el enlace.",
            }
          : {}),
        ...(branch
          ? {
              replicated: {
                published_with_own_link: branch.published,
                already_shared_kept: branch.kept,
                not_allowed_by_classification: branch.closed,
              },
            }
          : {}),
      },
      event: { label: `Hizo público «${target.title}»`, ok: true, changed: true },
    };
  }
  await writeShare(ctx.sql, owner, {
    kind: target.kind,
    targetId: target.targetId,
    title: target.title,
    visibility: "private",
    access: "read",
    userIds: [],
    orgIds: [],
  });
  const above = await publicFoldersAbove(ctx.sql, owner, target);
  let left = 0;
  if (above.some((folder) => !folder.excluded)) {
    const out = await setPublicExclusion(ctx.sql, owner, target, true);
    left = out.folders;
    for (const item of out.unpublish)
      await writeShare(ctx.sql, owner, {
        ...item,
        title: "",
        visibility: "private",
        access: "read",
        userIds: [],
        orgIds: [],
      });
  }
  return {
    result: {
      ...(await sharingOf(ctx.sql, owner, target)),
      ...(left ? { taken_out_of_public_folders: left } : {}),
    },
    event: { label: `Hizo privado «${target.title}»`, ok: true, changed: true },
  };
}

/**
 * What an organization's administrator gives one of its people (or everyone in it) of something
 * shared with the organization, never more than it was given.
 */
export async function setOrgMemberPermission(
  ctx: Ctx,
  input: { share: string; org: string; person: string; access: MemberAccess | null },
): Promise<ToolResult> {
  const label = "No repartió el permiso";
  const orgIds = await administeredOrgs(
    ctx.sql,
    ctx.userId,
    await isSystemAdmin(ctx.sql, ctx.userId),
  );
  if (orgIds.length === 0)
    return fail(label, "Solo quien administra una organización reparte lo compartido con ella.");
  const key = input.share.trim().toLowerCase();
  const orgKey = input.org.trim().toLowerCase();
  const all = await orgShares(ctx.sql, orgIds);
  const fits = all.filter(
    (one) =>
      (!orgKey || one.orgName.toLowerCase().includes(orgKey) || one.orgId === input.org.trim()) &&
      (one.shareId === input.share.trim() || one.title.toLowerCase().includes(key)),
  );
  const exact = fits.filter(
    (one) => one.title.toLowerCase() === key || one.shareId === input.share.trim(),
  );
  const pool = exact.length ? exact : fits;
  const shown = (one: (typeof all)[number]) => ({
    share_id: one.shareId,
    title: one.title,
    organization: one.orgName,
    received: LEVEL_NAMES[one.access],
  });
  const [grant] = pool;
  if (!grant || pool.length > 1)
    return fail(
      label,
      pool.length
        ? "Hay varios. Di cuál con share_id u organization:"
        : "No encontré eso entre lo compartido con tus organizaciones.",
      { shared_with_your_organizations: (pool.length ? pool : all).slice(0, 30).map(shown) },
    );
  const whole = ["", "toda la organizacion", "toda la organización", "todos", "everyone"].includes(
    input.person.trim().toLowerCase(),
  );
  let userId: string | null = null;
  let who = grant.orgName;
  if (!whole) {
    const ids = await peopleBelow(ctx.sql, grant.orgId, input.person, []);
    const names = await peopleNames(ctx.sql, ids);
    const personKey = input.person.trim().toLowerCase();
    const exactPeople = names.filter(
      (one) => one.name.toLowerCase() === personKey || one.loginName.toLowerCase() === personKey,
    );
    const candidates = exactPeople.length ? exactPeople : names;
    const [person] = candidates;
    if (!person || candidates.length > 1)
      return fail(
        label,
        candidates.length
          ? "Hay varias personas así. Di cuál con su usuario:"
          : "Esa persona no es de la organización.",
        candidates.length
          ? { people: candidates.slice(0, 15).map((one) => one.loginName || one.name) }
          : {},
      );
    userId = person.id;
    who = person.name || person.loginName;
  }
  const done =
    userId === null
      ? await setOrgShareDefault(ctx.sql, {
          shareId: grant.shareId,
          orgId: grant.orgId,
          access: input.access,
        })
      : await setOrgShareMember(ctx.sql, {
          shareId: grant.shareId,
          orgId: grant.orgId,
          userId,
          access: input.access,
        });
  if (!done.ok) return fail(label, done.error, { received: LEVEL_NAMES[grant.access] });
  const [after] = await orgShares(ctx.sql, [grant.orgId], grant);
  const level =
    userId && after ? (await orgShareMembers(ctx.sql, after, [userId]))[0]?.level : null;
  return {
    result: {
      ...shown(after ?? grant),
      ...(userId
        ? { person: who, now_has: LEVEL_NAMES[level ?? "none"] }
        : {
            everyone_gets:
              after?.memberAccess === null || !after
                ? `lo recibido (${LEVEL_NAMES[grant.access]})`
                : LEVEL_NAMES[after.memberAccess],
          }),
    },
    event: {
      label: `Repartió «${grant.title}» a ${who}`,
      ok: true,
      changed: true,
    },
  };
}

/** The link anyone uses an application with, given, renewed or taken away. */
export async function publishApplication(
  ctx: Ctx,
  target: ShareTargetOf,
  input: { publish: boolean; expires: string },
): Promise<ToolResult> {
  const label = "No publicó la aplicación";
  const owner = await ownerOf(ctx, target);
  if (!owner) return fail(label, NOT_THEIRS);
  if (!(await appDocument(ctx.sql, owner, target.targetId)))
    return fail(label, "Eso no es una aplicación (.aplicacion).");
  if (!input.publish) {
    const ended = await unpublishApp(ctx.sql, owner, target.targetId, ctx.actorName);
    if (!ended) return fail(label, "No estaba publicada.");
    return {
      result: { title: target.title, published: false },
      event: { label: `Dejó de publicar «${target.title}»`, ok: true, changed: true },
    };
  }
  const never = input.expires.toLowerCase() === "never";
  const expiresAt = input.expires && !never ? expiryAt("date", input.expires, 0) : null;
  if (input.expires && !never && (!expiresAt || expiresAt <= Date.now()))
    return fail(label, "expires: una fecha que esté por llegar (AAAA-MM-DD), o never.");
  if (!(await moduleOnFor(ctx.sql, "aplicaciones", owner))) return fail(label, MODULE_OFF);
  const done = await publishApp(
    ctx.sql,
    owner,
    target.targetId,
    input.expires ? expiresAt : undefined,
  );
  if (!done.ok) return fail(label, done.error);
  const { link, shows } = await appLinkState(ctx.sql, owner, target.targetId);
  return {
    result: {
      title: target.title,
      published: true,
      link: publicLink(link?.token ?? null, "a"),
      expires: link?.expiresAt ? new Date(link.expiresAt).toISOString() : null,
      anyone_can_see: shows.map((table) => ({ table: table.title, columns: table.columns })),
    },
    event: { label: `Publicó la aplicación «${target.title}»`, ok: true, changed: true },
  };
}
