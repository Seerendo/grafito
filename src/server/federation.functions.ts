import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { isCapability, type Capability } from "@/domain/federation/capabilities";
import { hubAddress, readJoinCode } from "@/domain/federation/join-code";
import { federationMode } from "@/domain/federation/mode";
import { connectivity } from "@/domain/federation/trust";
import type { Sql } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { heartbeatSeconds, offlineSeconds } from "@/server/federation/config";
import * as hub from "@/server/federation/hub";
import { listFederationEvents } from "@/server/federation/events";
import { ensureIdentity, renameSelf } from "@/server/federation/identity";
import { keyIdOf } from "@/server/federation/instance-key";
import * as node from "@/server/federation/node";
import { requireLease } from "@/server/lease";
import { isSystemAdmin, readUserProfile } from "@/server/profile";
import * as status from "@/server/federation/status";
import { APP_VERSION } from "@/server/version";

/**
 * The screens of the federation. Only for the system's administrators: who a server trusts is not
 * something a role gives.
 */

const DENIED = { ok: false as const, error: "Sin permiso." };
const software = APP_VERSION;

async function administrator(
  userId: string,
  wanted: "hub" | "node" | null,
): Promise<{ sql: Sql; actor: hub.Actor } | null> {
  const sql = await requireLease(userId);
  if (wanted && federationMode(process.env.FEDERATION_MODE) !== wanted) return null;
  if (!(await isSystemAdmin(sql, userId))) return null;
  const profile = await readUserProfile(sql, userId);
  return { sql, actor: { id: userId, name: profile.loginName || profile.displayName } };
}

/** Which section the administration shows; null for none. */
export const federationSection = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const mode = federationMode(process.env.FEDERATION_MODE);
    return mode !== "standalone" && (await administrator(context.userId, null)) ? mode : null;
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
    const admin = await administrator(context.userId, null);
    if (!admin || federationMode(process.env.FEDERATION_MODE) === "standalone") return DENIED;
    await renameSelf(admin.sql, data.name);
    return { ok: true as const };
  });

// Hub -------------------------------------------------------------------------------------------

export const hubState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const admin = await administrator(context.userId, "hub");
    if (!admin) return DENIED;
    const { sql } = admin;
    const limits = { heartbeatSeconds: heartbeatSeconds(), offlineSeconds: offlineSeconds() };
    const me = await self(sql);
    const now = Date.now();
    const [nodes, invites, events, reports, alerts, bytes, days] = await Promise.all([
      hub.listNodes(sql),
      hub.listInvites(sql),
      listFederationEvents(sql),
      status.listReports(sql),
      status.listAlerts(sql),
      status.centralBytes(sql),
      status.keptDays(sql),
    ]);
    const failing = new Set(
      alerts.filter((item) => !item.closedAt && item.kind !== "offline").map((item) => item.nodeId),
    );
    return {
      ok: true as const,
      self: me,
      address: hubAddress(process.env.BETTER_AUTH_URL ?? "") ?? "",
      nodes: nodes.map((item) => ({
        ...item,
        connectivity: connectivity(item.seenAt, now, limits, failing.has(item.id)),
        report: reports.get(item.id)?.report ?? null,
        reportedAt: reports.get(item.id)?.at ?? null,
      })),
      invites,
      events,
      alerts,
      bytes,
      days,
    };
  });

/** The summaries of one node: the last day by hours, or the last month by days. */
export const nodeHistory = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => byId.extend({ period: z.enum(["hour", "day"]) }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await administrator(context.userId, "hub");
    if (!admin) return { ok: false as const };
    return { ok: true as const, rows: await status.listMetrics(admin.sql, data.id, data.period) };
  });

/** How long the record is kept, on either side; on the Hub, also the hours and the alerts. */
export const saveKeptDays = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ days: z.number().int() }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await administrator(context.userId, null);
    if (!admin || federationMode(process.env.FEDERATION_MODE) === "standalone") return DENIED;
    if (!(await status.setKeptDays(admin.sql, data.days)))
      return { ok: false as const, error: "Entre 7 y 3650 días." };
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
    const admin = await administrator(context.userId, "hub");
    return admin ? hub.createInvite(admin.sql, admin.actor, data) : DENIED;
  });

export const cancelInvite = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => byId.parse(input))
  .handler(async ({ context, data }) => {
    const admin = await administrator(context.userId, "hub");
    return admin ? hub.cancelInvite(admin.sql, admin.actor, data.id) : DENIED;
  });

export const decideNode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    byId.extend({ to: z.enum(["active", "suspended", "revoked"]) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const admin = await administrator(context.userId, "hub");
    return admin ? hub.decide(admin.sql, admin.actor, data.id, data.to) : DENIED;
  });

// Node ------------------------------------------------------------------------------------------

export const nodeState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const admin = await administrator(context.userId, "node");
    if (!admin) return DENIED;
    const { sql } = admin;
    const me = await self(sql);
    const [link, delegation, events, days] = await Promise.all([
      node.showLink(sql),
      node.listDelegation(sql),
      listFederationEvents(sql),
      status.keptDays(sql),
    ]);
    return { ok: true as const, self: me, link, delegation, events, days };
  });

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
    if (!(await administrator(context.userId, "node"))) return DENIED;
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
    const admin = await administrator(context.userId, "node");
    if (!admin) return DENIED;
    const input = { ...data, caPem: data.caPem.trim() || null };
    return node.join(admin.sql, admin.actor, input, { software });
  });

export const saveDelegated = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ delegation }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await administrator(context.userId, "node");
    return admin ? node.saveDelegation(admin.sql, admin.actor, data.delegation) : DENIED;
  });

export const pauseLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ paused: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await administrator(context.userId, "node");
    return admin ? node.pause(admin.sql, admin.actor, data.paused) : DENIED;
  });

export const leaveHub = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const admin = await administrator(context.userId, "node");
    return admin ? node.leave(admin.sql, admin.actor, { software }) : DENIED;
  });

/** A new key for this instance, on either side. */
export const rotateKey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const mode = federationMode(process.env.FEDERATION_MODE);
    const admin = mode === "standalone" ? null : await administrator(context.userId, mode);
    if (!admin) return DENIED;
    return mode === "hub"
      ? hub.rotateHubKey(admin.sql, admin.actor)
      : node.rotateNodeKey(admin.sql, admin.actor);
  });
