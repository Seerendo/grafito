import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { isCapability, type Capability, WITHIN_REACH } from "@/domain/federation/capabilities";
import {
  type CommandName,
  operation,
  type OutputOf,
  type QueryName,
} from "@/domain/federation/operations";
import { hubAddress, readJoinCode } from "@/domain/federation/join-code";
import { federationMode } from "@/domain/federation/mode";
import { connectivity } from "@/domain/federation/trust";
import type { Sql } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { withPaths } from "@/domain/orgs";
import { heartbeatSeconds, offlineSeconds } from "@/server/federation/config";
import * as hub from "@/server/federation/hub";
import * as asking from "@/server/federation/asking";
import { listFederationEvents, recordFederationEvent } from "@/server/federation/events";
import { ensureIdentity, renameSelf } from "@/server/federation/identity";
import { keyIdOf } from "@/server/federation/instance-key";
import * as node from "@/server/federation/node";
import * as recovery from "@/server/federation/recovery";
import * as policies from "@/server/federation/policies";
import * as received from "@/server/federation/received";
import { policyEffects } from "@/server/policy";
import * as inbox from "@/server/federation/inbox";
import * as introductions from "@/server/federation/introductions";
import * as peers from "@/server/federation/peers";
import * as visits from "@/server/federation/visits";
import { isLightHub } from "@/domain/federation/light";
import { peopleEffects } from "@/server/visits";
import { workNow } from "@/server/federation/poll";
import { requireLease } from "@/server/lease";
import { orgsPage, listOrgs } from "@/server/orgs";
import { peopleNames, peoplePage } from "@/server/people";
import { allows, isSystemAdmin, readUserProfile } from "@/server/profile";
import { ProjectError } from "@/server/projects/access";
import { listShown, unshowProject } from "@/server/projects/figures";
import { remoteEffects } from "@/server/remote";
import * as status from "@/server/federation/status";
import { APP_VERSION, dataVersion } from "@/server/version";
import { measureBefore } from "@/server/measure";
import { lookForReleases, readReleases, turnReleases } from "@/server/federation/releases";
import * as updates from "@/server/federation/updates";

/**
 * The screens of the federation. The system's administrators may do all of it; anybody else, what
 * the permissions of their role say (federation/access.ts), and on the Hub ask only the nodes they
 * were assigned.
 */

const DENIED = { ok: false as const, error: "Sin permiso." };
const software = APP_VERSION;
const modeNow = () => federationMode(process.env.FEDERATION_MODE);

type Right = "view" | "manage" | "operate" | "policies" | "delegate";
const OF_MODE = {
  standalone: [],
  hub: ["view", "manage", "operate", "policies"],
  node: ["delegate"],
} as const satisfies Record<string, readonly Right[]>;

/** Who asks and what they may do in the present mode; null when it is nothing. */
async function whoAsks(userId: string) {
  const sql = await requireLease(userId);
  const [everything, profile] = await Promise.all([
    isSystemAdmin(sql, userId),
    readUserProfile(sql, userId),
  ]);
  const rights = new Set<Right>(
    OF_MODE[modeNow()].filter((right) => everything || allows(profile, `federation.${right}`)),
  );
  if (!rights.size) return null;
  const actor: hub.Actor = { id: userId, name: profile.loginName || profile.displayName };
  return { sql, actor, rights, everything };
}

/** For what needs one permission, or any of some. Those of the other mode are nobody's. */
async function allowed(userId: string, ...wanted: Right[]) {
  const who = await whoAsks(userId);
  return who && wanted.some((right) => who.rights.has(right)) ? who : null;
}

/** Which section the administration shows; null for none. */
export const federationSection = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const mode = modeNow();
    return mode !== "standalone" && (await whoAsks(context.userId)) ? mode : null;
  });

async function self(sql: Sql) {
  const identity = await ensureIdentity(sql);
  return {
    id: identity.instanceId,
    name: identity.name,
    keyId: identity.state === "ready" ? identity.key.id : null,
  };
}

const byId = z.object({ id: z.uuid() });
const nameInput = z.object({ name: z.string().trim().min(1).max(80) });
export const renameInstance = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => nameInput.parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage", "delegate");
    if (!admin) return DENIED;
    await renameSelf(admin.sql, data.name);
    return { ok: true as const };
  });

// Hub -------------------------------------------------------------------------------------------

export const hubState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const who = await allowed(context.userId, "view", "manage", "operate", "policies");
    if (!who) return DENIED;
    const { sql, rights, everything } = who;
    /** Whoever only operates sees the nodes assigned to them, and what they asked. */
    const all = rights.has("view") || rights.has("manage") || rights.has("policies");
    const limits = { heartbeatSeconds: heartbeatSeconds(), offlineSeconds: offlineSeconds() };
    const me = await self(sql);
    const now = Date.now();
    const [
      nodes,
      invites,
      events,
      reports,
      alerts,
      bytes,
      days,
      mine,
      operators,
      operations,
      written,
      kept,
      introduced,
      people,
    ] = await Promise.all([
      hub.listNodes(sql),
      rights.has("manage") ? hub.listInvites(sql) : [],
      all ? listFederationEvents(sql) : [],
      status.listReports(sql),
      status.listAlerts(sql),
      status.centralBytes(sql),
      status.keptDays(sql),
      asking.listOperators(sql, context.userId),
      rights.has("manage") ? asking.listOperators(sql) : [],
      asking.listOperations(sql, all ? null : context.userId),
      all ? policies.listPolicies(sql) : [],
      rights.has("manage") ? recovery.recoveryState(sql) : null,
      rights.has("manage") ? introductions.listIntroductions(sql) : null,
      rights.has("manage") ? peopleHere(sql) : null,
    ]);
    const failing = new Set(
      alerts.filter((item) => !item.closedAt && item.kind !== "offline").map((item) => item.nodeId),
    );
    const assigned = new Map(mine.map((item) => [item.nodeId, item.capabilities]));
    /** What this person may ask the node for, that the node said it delegates. */
    const askable = (item: hub.HubNode) =>
      rights.has("operate")
        ? item.delegation
            .map((given) => given.capability)
            .filter((name) => everything || assigned.get(item.id)?.includes(name))
        : [];
    return {
      ok: true as const,
      me: context.userId,
      may: {
        view: all,
        manage: rights.has("manage"),
        policies: rights.has("policies"),
        cancelAny: everything,
      },
      self: me,
      version: APP_VERSION,
      data: (await dataVersion(sql)) ?? "",
      address: hubAddress(process.env.BETTER_AUTH_URL ?? "") ?? "",
      nodes: nodes
        .filter((item) => all || assigned.has(item.id))
        .map((item) => ({
          ...item,
          connectivity: connectivity(item.seenAt, now, limits, failing.has(item.id)),
          report: all ? (reports.get(item.id)?.report ?? null) : null,
          reportedAt: all ? (reports.get(item.id)?.at ?? null) : null,
          askable: askable(item),
        })),
      invites,
      events,
      alerts: all ? alerts : [],
      bytes,
      days,
      operators,
      operations,
      policies: written,
      recovery: kept,
      introduced,
      people,
      releases: await readReleases(sql),
      // For the roles of the nodes: those the ceiling lets give.
      permissions: await sql<{ key: string; label: string }>`
        select key, label from app_permission
        where key = any(string_to_array(${[...WITHIN_REACH].join("\n")}, E'\\n'))
        order by sort, label
      `,
    };
  });

/** The person as the node will hear of them. */
async function asker(userId: string): Promise<{ sql: Sql; who: asking.Asker } | null> {
  const found = await allowed(userId, "operate");
  if (!found) return null;
  const { sql, actor, everything } = found;
  const [row] = await sql<{ second_factor: boolean | null }>`
    select "twoFactorEnabled" as second_factor from "user" where id = ${userId}
  `;
  return { sql, who: { ...actor, secondFactor: row?.second_factor === true, everything } };
}

const ofKind = (kind: "query" | "command") =>
  z.string().refine((name) => operation(name)?.kind === kind);
const asked = byId.extend({ input: z.record(z.string(), z.unknown()) });

/** Asks a node now. The answer goes to the screen and stays nowhere (federation/asking.ts). */
export const askNode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => asked.extend({ operation: ofKind("query") }).parse(input))
  .handler(async ({ context, data }) => {
    const found = await asker(context.userId);
    if (!found) return DENIED;
    const name = data.operation as QueryName;
    const answer = await asking.askQuery(found.sql, found.who, data.id, name, data.input as never);
    return answer.ok ? { ...answer, data: answer.data as OutputOf<QueryName> } : answer;
  });

const PROJECTS: Capability = "federation.projects.read";
/** Nodes asked at the same time: the others wait their turn. */
const AT_ONCE = 4;

type Asked = { id: string; name: string } & (
  { ok: true; data: OutputOf<"projects.list">; at: number } | { ok: false; error: string }
);

/**
 * The first page of projects of every node that delegates them and this person may ask, as each
 * one says it. Nothing is added up nor kept here: the screen groups what it gets.
 */
export const askProjectsEverywhere = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const found = await asker(context.userId);
    if (!found) return DENIED;
    const { sql, who } = found;
    const nodes: { id: string; name: string }[] = [];
    for (const item of await hub.listNodes(sql))
      if (
        item.trust === "active" &&
        item.delegation.some((given) => given.capability === PROJECTS) &&
        (await asking.mayAsk(sql, who, item.id, PROJECTS))
      )
        nodes.push({ id: item.id, name: item.name });
    const answers: Asked[] = [];
    for (let at = 0; at < nodes.length; at += AT_ONCE)
      answers.push(
        ...(await Promise.all(
          nodes.slice(at, at + AT_ONCE).map(async (item): Promise<Asked> => {
            const input = { query: "", page: 0 };
            const answer = await asking.askQuery(sql, who, item.id, "projects.list", input);
            return { ...item, ...answer };
          }),
        )),
      );
    return { ok: true as const, nodes: answers };
  });

export const commandNode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    asked.extend({ operation: ofKind("command"), subject: z.string().max(200) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const found = await asker(context.userId);
    if (!found) return DENIED;
    const name = data.operation as CommandName;
    const input = data.input as never;
    return asking.askCommand(found.sql, found.who, data.id, name, input, data.subject);
  });

export const cancelCommand = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => byId.parse(input))
  .handler(async ({ context, data }) => {
    const found = await asker(context.userId);
    return found ? asking.cancelCommand(found.sql, found.who, data.id) : DENIED;
  });

const search = z.object({ query: z.string().max(120) });

/** People of this Hub, to choose who may ask. */
export const operatorCandidates = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => search.parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage");
    if (!admin) return [];
    const { ids } = await peoplePage(admin.sql, { ...data, page: 0 });
    return peopleNames(admin.sql, ids.slice(0, 20));
  });

export const saveOperator = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        userId: z.string().min(1).max(80),
        nodeId: z.uuid(),
        capabilities: z.array(z.custom<Capability>(isCapability)).max(64),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage");
    if (!admin) return DENIED;
    // Or whoever hands out permissions would hand them to themselves.
    if (data.userId === context.userId && !admin.everything)
      return { ok: false as const, error: "No puedes asignarte permisos a ti." };
    return asking.setOperator(admin.sql, admin.actor, data);
  });

/** The summaries of one node: the last day by hours, or the last month by days. */
export const nodeHistory = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => byId.extend({ period: z.enum(["hour", "day"]) }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "view", "manage", "policies");
    if (!admin) return { ok: false as const };
    return { ok: true as const, rows: await status.listMetrics(admin.sql, data.id, data.period) };
  });

/** How long the record is kept, on either side; on the Hub, also the hours and the alerts. */
export const saveKeptDays = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ days: z.number().int() }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage", "delegate");
    if (!admin) return DENIED;
    if (!(await status.setKeptDays(admin.sql, data.days)))
      return { ok: false as const, error: "Entre 7 y 3650 días." };
    return { ok: true as const };
  });

/** Whether the Hub asks GitHub once a day for the newest version. Turned on, it asks now. */
export const saveReleases = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ on: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage");
    if (!admin) return DENIED;
    await turnReleases(admin.sql, data.on);
    await recordFederationEvent(admin.sql, {
      actor: admin.actor.name,
      operation: "update.look",
      resource: data.on ? "on" : "off",
      outcome: "ok",
    });
    if (data.on) await lookForReleases(admin.sql, APP_VERSION, { now: true });
    return { ok: true as const };
  });

export const inviteNode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        label: z.string().trim().min(1).max(80),
        url: z.string().max(300),
        hours: z.number().int().min(1).max(168),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage");
    return admin ? hub.createInvite(admin.sql, admin.actor, data) : DENIED;
  });

export const cancelInvite = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => byId.parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage");
    return admin ? hub.cancelInvite(admin.sql, admin.actor, data.id) : DENIED;
  });

export const decideNode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    byId.extend({ to: z.enum(["active", "suspended", "revoked"]) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage");
    return admin ? hub.decide(admin.sql, admin.actor, data.id, data.to) : DENIED;
  });

const onNode = byId.extend({ nodeId: z.uuid() });

/** A new policy, or the next version of one: what was published does not change. */
export const publishPolicy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.uuid().nullable(),
        name: z.string().trim().min(1).max(80),
        startsAt: z.number().int().positive().max(8.64e15).nullable(),
        rules: z.record(z.string().max(40), z.unknown()),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "policies");
    return admin ? policies.publishPolicy(admin.sql, admin.actor, data) : DENIED;
  });

export const deletePolicy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => byId.parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "policies");
    return admin ? policies.deletePolicy(admin.sql, admin.actor, data.id) : DENIED;
  });

export const assignPolicy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => onNode.extend({ assigned: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "policies");
    return admin ? policies.assignPolicy(admin.sql, admin.actor, data) : DENIED;
  });

/** With a date the exception is given until then; without one it is refused or taken back. */
export const decideException = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    onNode
      .extend({
        rule: z.string().max(40),
        at: z.number().int(),
        until: z.number().int().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "policies");
    return admin ? policies.decideException(admin.sql, admin.actor, data) : DENIED;
  });

// Node ------------------------------------------------------------------------------------------

export const nodeState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const admin = await allowed(context.userId, "delegate");
    if (!admin) return DENIED;
    const { sql } = admin;
    const me = await self(sql);
    const plan = await updates.readPlan(sql);
    const pending = plan?.state === "planned" || plan?.state === "late";
    const [link, delegation, organizations, orders, held, events, days, people, checks, shown] =
      await Promise.all([
        node.showLink(sql),
        node.listDelegation(sql),
        limitedTo(sql),
        inbox.listReceived(sql, remoteEffects),
        received.listPoliciesReceived(sql, policyEffects),
        listFederationEvents(sql),
        status.keptDays(sql),
        peopleHere(sql),
        pending ? updates.planChecks(sql, () => measureBefore(sql)) : [],
        listShown(sql),
      ]);
    return {
      ok: true as const,
      self: me,
      people,
      link,
      delegation,
      organizations,
      shown,
      received: orders,
      policies: held,
      plan,
      checks,
      version: APP_VERSION,
      events,
      days,
    };
  });

/** Whoever administers the node may stop showing any project, without being in it. */
export const hideShownProject = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ projectId: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "delegate");
    if (!admin) return DENIED;
    // A project that is no longer there is shown no more either.
    await unshowProject(admin.sql, admin.actor, data.projectId, false).catch((error: unknown) => {
      if (!(error instanceof ProjectError)) throw error;
    });
    return { ok: true as const };
  });

// People of other instances --------------------------------------------------------------------

/** A light Hub has nothing to let anybody in to: its people only go. */
const peopleHere = async (sql: Sql) => ({
  ...(await visits.peopleState(sql)),
  receives: !isLightHub(process.env),
});

export const introduceInstances = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ one: z.uuid(), other: z.uuid(), introduced: z.boolean() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage");
    if (!admin) return DENIED;
    const act = data.introduced ? introductions.introduce : introductions.separate;
    return act(admin.sql, admin.actor, data.one, data.other);
  });

export const turnPeople = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ on: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage", "delegate");
    return admin ? peers.turnPeople(admin.sql, admin.actor, data.on, peopleEffects) : DENIED;
  });

export const savePeer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    byId
      .extend({
        keyId: z.string().max(80),
        outgoing: z.boolean(),
        incoming: z.boolean(),
        approval: z.boolean(),
        secondFactor: z.boolean(),
        agents: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage", "delegate");
    if (!admin) return DENIED;
    const incoming = data.incoming && !isLightHub(process.env);
    return peers.savePeer(admin.sql, admin.actor, { ...data, incoming }, peopleEffects);
  });

export const decideGuest = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => byId.extend({ to: z.enum(["admitted", "closed"]) }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage", "delegate");
    return admin
      ? visits.decideGuest(admin.sql, admin.actor, data.id, data.to, peopleEffects)
      : DENIED;
  });

/** The organizations of the delegation with their names, or null for all. */
async function limitedTo(sql: Sql) {
  const ids = await node.delegatedOrgs(sql);
  if (!ids) return null;
  const paths = new Map(withPaths(await listOrgs(sql)).map((org) => [org.id, org.path]));
  return ids.map((id) => ({ id, path: paths.get(id) ?? "" }));
}

export const orgCandidates = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => search.parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "delegate");
    if (!admin) return [];
    const { rows } = orgsPage(await listOrgs(admin.sql), { ...data, page: 0 });
    return rows.slice(0, 20).map(({ id, path }) => ({ id, path }));
  });

/** Approve or refuse something the Hub asked for. */
export const decideReceived = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    byId
      .extend({ approve: z.boolean(), at: z.number().int().positive().nullable().default(null) })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "delegate");
    if (!admin) return DENIED;
    const done = await inbox.decideReceived(admin.sql, admin.actor, data.id, data.approve, data.at);
    // Now, and not when the request that waits at the Hub ends.
    if (done.ok) void workNow(admin.sql, remoteEffects);
    return done;
  });

/** Another day for the update that was approved, or none. */
export const changePlan = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ at: z.number().int().positive().nullable() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "delegate");
    return admin ? updates.changePlan(admin.sql, admin.actor, data.at) : DENIED;
  });

const aboutRule = byId.extend({ version: z.number().int(), rule: z.string().max(40) });

/** Accept a rule of a policy of the Hub, or stay with what is set here. */
export const decideRule = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => aboutRule.extend({ accept: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "delegate");
    return admin ? received.decideRule(admin.sql, admin.actor, data, policyEffects) : DENIED;
  });

/** Ask the Hub for an exception; without a reason, stop asking or give it back. */
export const askException = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    aboutRule.extend({ reason: z.string().trim().min(1).max(300).nullable() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "delegate");
    return admin ? received.askException(admin.sql, admin.actor, data, policyEffects) : DENIED;
  });

/** After what may end the policies: what they asked for stays as the setting of this node. */
async function settled<T extends { ok: boolean }>(sql: Sql, outcome: T): Promise<T> {
  if (outcome.ok) await received.enforce(sql, policyEffects);
  return outcome;
}

const delegation = z
  .array(
    z.object({
      capability: z.custom<Capability>(isCapability),
      approval: z.boolean(),
    }),
  )
  .max(64);

/** Who wrote a code, before anything is sent. */
export const readCode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ code: z.string().max(4000) }).parse(input))
  .handler(async ({ context, data }) => {
    if (!(await allowed(context.userId, "delegate"))) return DENIED;
    const code = readJoinCode(data.code);
    if (!code)
      return {
        ok: false as const,
        error: "El código de vinculación no es válido o está incompleto.",
      };
    return { ok: true as const, url: code.url, keyId: keyIdOf(code.hubKey) };
  });

export const joinHub = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    nameInput
      .extend({
        code: z.string().max(4000),
        delegation,
        allowPrivate: z.boolean(),
        caPem: z.string().max(20_000),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "delegate");
    if (!admin) return DENIED;
    const input = { ...data, caPem: data.caPem.trim() || null };
    // What the Hub before this one left, if it has not been settled yet.
    await received.enforce(admin.sql, policyEffects);
    return node.join(admin.sql, admin.actor, input, { software });
  });

export const saveDelegated = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        delegation,
        organizations: z.array(z.string().min(1).max(80)).max(100).nullable(),
        until: z.number().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "delegate");
    if (!admin) return DENIED;
    const { sql, actor } = admin;
    return settled(sql, await node.saveDelegation(sql, actor, data.delegation, data));
  });

export const pauseLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ paused: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "delegate");
    return admin ? node.pause(admin.sql, admin.actor, data.paused) : DENIED;
  });

export const leaveHub = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const admin = await allowed(context.userId, "delegate");
    if (!admin) return DENIED;
    return settled(admin.sql, await node.leave(admin.sql, admin.actor, { software }));
  });

// Recovering the Hub (federation/recovery.ts) -----------------------------------------------------

/** A code nobody has yet: it counts once whoever asked says that they keep it. */
export const newRecoveryCode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) =>
    (await allowed(context.userId, "manage"))
      ? { ok: true as const, code: recovery.newRecovery() }
      : DENIED,
  );

const codeInput = z.object({ code: z.string().max(200) });
export const keepRecoveryCode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => codeInput.parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage");
    return admin ? recovery.keepRecovery(admin.sql, admin.actor, data.code) : DENIED;
  });

export const recoverHub = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => codeInput.parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage");
    return admin ? recovery.recover(admin.sql, admin.actor, data.code) : DENIED;
  });

/** `over`: what the copy could not know has been looked at. Otherwise, that there is a copy. */
export const markRestored = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ over: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await allowed(context.userId, "manage");
    if (!admin) return DENIED;
    return data.over
      ? recovery.closeRestored(admin.sql)
      : recovery.declareRestored(admin.sql, admin.actor);
  });

/** A new key for this instance, on either side. */
export const rotateKey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const admin = await allowed(context.userId, "manage", "delegate");
    if (!admin) return DENIED;
    return modeNow() === "hub"
      ? hub.rotateHubKey(admin.sql, admin.actor)
      : node.rotateNodeKey(admin.sql, admin.actor);
  });
