import { randomUUID } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { MAX_PLAN_PACKAGES, MAX_PLAN_TEXT } from "@/domain/call-plans";
import { MAX_CALL_NAME, MAX_CALL_TEXT, MAX_INVITED } from "@/domain/calls";
import { PERMISSION, type PermissionKey } from "@/domain/permissions";
import type { Sql } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { logActivity, recordAudit } from "@/server/audit";
import { blobBackend } from "@/server/blobs";
import { recorderUrl, startRecording, stopRecording } from "@/server/call-recordings";
import { callVault } from "@/server/call-storage";
import {
  answerPlan,
  cancelPlan,
  changePlan,
  createPlan,
  openPlan,
  plansInCalendar,
  readPlan,
  readPlans,
  showPlans,
  type Asks,
} from "@/server/call-plans";
import {
  answerDoor,
  CallError,
  callOf,
  createCall,
  declineCall,
  endCall,
  enterCall,
  inviteTo,
  leaveCall,
  listCalls,
  putOut,
  raiseHand,
  recordingOf,
  readCall,
  readLimits,
  setRole,
  silence,
  writeInCall,
  writeLimits,
} from "@/server/calls";
import { ChatError, type Actor } from "@/server/chat";
import { extensionActive } from "@/server/extensions";
import { isGuest } from "@/server/guests";
import { requireLease } from "@/server/lease";
import { livekit, MediaError, networkWarning, passFor, passForTest } from "@/server/livekit";
import { peopleAllowed, peopleNames } from "@/server/people";
import { allows, readPermissionGrants, readUserProfile } from "@/server/profile";
import { vaultChoices } from "@/server/vault-choices";

/**
 * Server functions of the video calls. Each one needs calls.use and the extension on, and looks up
 * again what the person may do in the call (server/calls.ts).
 */

const id = z.string().min(1).max(80);
const people = z.array(id).max(MAX_INVITED);

export async function openCalls(
  userId: string,
  ...also: PermissionKey[]
): Promise<{ sql: Sql; actor: Actor }> {
  const sql = await requireLease(userId);
  const [grants, rows, active] = await Promise.all([
    readPermissionGrants(sql, userId),
    sql<{ name: string }>`select name from "user" where id = ${userId}`,
    extensionActive(sql, "videollamadas"),
  ]);
  if (!allows(grants, PERMISSION.callsUse))
    throw new CallError("No tienes permiso para usar las videollamadas.");
  if (!active) throw new CallError("Las videollamadas no están disponibles ahora.");
  for (const permission of also)
    if (!allows(grants, permission)) throw new CallError("Tu rol no lo permite.");
  return { sql, actor: { id: userId, name: rows[0]?.name?.trim() || "Alguien" } };
}

export function callFailure(error: unknown): { ok: false; error: string } {
  if (error instanceof CallError || error instanceof ChatError)
    return { ok: false, error: error.message };
  console.error("[calls]", error);
  // LiveKit is away: a fetch that failed, or an answer that was not expected.
  if (
    error instanceof MediaError ||
    error instanceof TypeError ||
    (error as Error)?.name === "TimeoutError"
  )
    return { ok: false, error: "El servidor de videollamadas no responde." };
  return { ok: false, error: "No se pudo completar." };
}

/** What a person does in half a minute; past this it is a script. */
const BURST = 60;
const BURST_MS = 30_000;
const done = new Map<string, { from: number; count: number }>();

function notTooFast(userId: string): void {
  const now = Date.now();
  const mine = done.get(userId);
  if (!mine || now - mine.from > BURST_MS) {
    if (done.size > 10_000) done.clear();
    done.set(userId, { from: now, count: 1 });
  } else if (++mine.count > BURST)
    throw new CallError("Vas demasiado rápido: espera unos segundos.");
}

export const callsList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const { sql } = await openCalls(context.userId);
      const [calls, guest] = await Promise.all([
        listCalls(sql, context.userId),
        isGuest(sql, context.userId),
      ]);
      return { ok: true as const, calls, guest };
    } catch (error) {
      return callFailure(error);
    }
  });

export const callOfConversation = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ conversationId: id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await openCalls(context.userId);
      return { ok: true as const, call: await callOf(sql, context.userId, data.conversationId) };
    } catch (error) {
      return callFailure(error);
    }
  });

export const callStart = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        name: z.string().max(MAX_CALL_NAME).optional(),
        conversationId: id.optional(),
        people: people.optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await openCalls(
        context.userId,
        ...(data.conversationId ? [PERMISSION.chatUse] : []),
      );
      notTooFast(context.userId);
      return { ok: true as const, ...(await createCall(sql, actor, data)) };
    } catch (error) {
      return callFailure(error);
    }
  });

/**
 * For the look before entering: the call, if it is known to them, and whether it is being
 * recorded, that whoever has its link is told too.
 */
export const callBefore = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ callId: id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await openCalls(context.userId);
      const [calls, guest, recording] = await Promise.all([
        listCalls(sql, context.userId),
        isGuest(sql, context.userId),
        recordingOf(sql, data.callId),
      ]);
      const call = calls.find((one) => one.id === data.callId) ?? null;
      return { ok: true as const, call, guest, recorded: recording !== null };
    } catch (error) {
      return callFailure(error);
    }
  });

/** Into an empty room, to see whether the network of whoever comes from outside reaches it. */
export const callReach = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      await openCalls(context.userId);
      notTooFast(context.userId);
      const room = `test-${randomUUID()}`;
      await livekit.openTest(room);
      return { ok: true as const, pass: passForTest(room) };
    } catch (error) {
      return callFailure(error);
    }
  });

/**
 * Enter a call: what to connect to LiveKit with, or that they have to wait at the door. Whoever
 * comes from another instance is told first that it is being recorded, and says so with `told`.
 */
export const callEnter = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ callId: id, told: z.boolean().default(false) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await openCalls(context.userId);
      notTooFast(context.userId);
      if (
        !data.told &&
        (await recordingOf(sql, data.callId)) &&
        (await isGuest(sql, context.userId))
      )
        return { ok: true as const, recorded: true as const };
      const entered = await enterCall(sql, actor, data.callId);
      if (!entered.in)
        return {
          ok: true as const,
          recorded: false as const,
          waiting: true as const,
          name: entered.name,
        };
      return {
        ok: true as const,
        recorded: false as const,
        waiting: false as const,
        pass: passFor(data.callId, actor),
        call: await readCall(sql, context.userId, data.callId),
      };
    } catch (error) {
      return callFailure(error);
    }
  });

/** The call as it is now, after something may have been missed. */
export const callState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ callId: id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await openCalls(context.userId);
      return { ok: true as const, call: await readCall(sql, context.userId, data.callId) };
    } catch (error) {
      return callFailure(error);
    }
  });

/** Hang up or stop waiting; `decline`: it rings and they will not come. */
export const callLeave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ callId: id, decline: z.boolean().optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      // Also with the extension off: it only takes the person out.
      const sql = await requireLease(context.userId);
      await (data.decline ? declineCall : leaveCall)(sql, context.userId, data.callId);
      return { ok: true as const };
    } catch (error) {
      return callFailure(error);
    }
  });

export const callInvite = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ callId: id, people }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await openCalls(context.userId);
      notTooFast(context.userId);
      return { ok: true as const, rung: await inviteTo(sql, actor, data.callId, data.people) };
    } catch (error) {
      return callFailure(error);
    }
  });

export const callSay = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ callId: id, text: z.string().min(1).max(MAX_CALL_TEXT) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await openCalls(context.userId);
      notTooFast(context.userId);
      return { ok: true as const, message: await writeInCall(sql, actor, data.callId, data.text) };
    } catch (error) {
      return callFailure(error);
    }
  });

/** What is done to somebody in a call; all but one's own hand is for who runs it. */
export const callPerson = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        callId: id,
        personId: id,
        what: z.enum([
          "admit",
          "refuse",
          "mute",
          "remove",
          "cohost",
          "member",
          "hand-up",
          "hand-down",
        ]),
      })
      .parse(input),
  )
  .handler(async ({ context, data: { callId, personId, what } }) => {
    try {
      const { sql } = await openCalls(context.userId);
      notTooFast(context.userId);
      const me = context.userId;
      if (what === "admit" || what === "refuse")
        await answerDoor(sql, me, callId, personId, what === "admit");
      else if (what === "mute") await silence(sql, me, callId, personId);
      else if (what === "remove") await putOut(sql, me, callId, personId);
      else if (what === "cohost" || what === "member")
        await setRole(sql, me, callId, personId, what);
      else await raiseHand(sql, me, callId, personId, what === "hand-up");
      return { ok: true as const };
    } catch (error) {
      return callFailure(error);
    }
  });

export const callEnd = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ callId: id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await openCalls(context.userId);
      await endCall(sql, context.userId, data.callId);
      return { ok: true as const };
    } catch (error) {
      return callFailure(error);
    }
  });

/** People who may be called, by a piece of their name. */
export const callPeople = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ query: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await openCalls(context.userId);
      const ids = await peopleAllowed(sql, PERMISSION.callsUse, data.query, context.userId);
      return { ok: true as const, people: await peopleNames(sql, ids) };
    } catch (error) {
      return callFailure(error);
    }
  });

// ── For a day and an hour ─────────────────────────────────────────────────────

/** The projects are said only to whom they are for: without them a call has no project or work. */
async function openPlans(userId: string): Promise<{ sql: Sql; actor: Actor; asks: Asks }> {
  const { sql, actor } = await openCalls(userId);
  const [grants, active] = await Promise.all([
    readPermissionGrants(sql, userId),
    extensionActive(sql, "proyectos"),
  ]);
  return {
    sql,
    actor,
    asks: { id: userId, projects: active && allows(grants, PERMISSION.projectsUse) },
  };
}

const moment = z.number().int().min(0).max(8_640_000_000_000_000);
const planShape = z.object({
  name: z.string().max(MAX_CALL_NAME),
  description: z.string().max(MAX_PLAN_TEXT),
  start: moment,
  end: moment,
  alert: z.number().int().min(0).max(10_080).nullable(),
  projectId: id.nullable(),
  people,
  packages: z.array(id).max(MAX_PLAN_PACKAGES),
});

/** Those to come, or those that were: one's own, or those of a project or a package. */
export const plansList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({ projectId: id.optional(), packageId: id.optional(), past: z.boolean().optional() })
      .parse(input),
  )
  .handler(async ({ context, data: { past, ...data } }) => {
    try {
      const { sql, asks } = await openPlans(context.userId);
      const now = Date.now();
      return {
        ok: true as const,
        plans: await readPlans(sql, asks, {
          ...data,
          ...(past ? { to: now, last: true } : { from: now }),
        }),
      };
    } catch (error) {
      return callFailure(error);
    }
  });

export const planRead = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql, asks } = await openPlans(context.userId);
      return { ok: true as const, plan: await readPlan(sql, asks, data.id) };
    } catch (error) {
      return callFailure(error);
    }
  });

/** Plan one or, with its id, change it. `left`: those who may not be in it. */
export const planSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({ was: z.object({ id, version: z.number().int() }).nullable(), plan: planShape })
      .parse(input),
  )
  .handler(async ({ context, data: { was, plan } }) => {
    try {
      const { sql, actor, asks } = await openPlans(context.userId);
      notTooFast(context.userId);
      const done = was
        ? { id: was.id, ...(await changePlan(sql, actor, asks, was.id, was.version, plan)) }
        : await createPlan(sql, actor, asks, plan);
      const left = await peopleNames(sql, done.left);
      return { ok: true as const, id: done.id, left: left.map((one) => one.name) };
    } catch (error) {
      return callFailure(error);
    }
  });

export const planDo = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ id, what: z.enum(["yes", "no", "cancel"]) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor, asks } = await openPlans(context.userId);
      notTooFast(context.userId);
      if (data.what === "cancel") await cancelPlan(sql, actor, asks, data.id);
      else await answerPlan(sql, context.userId, data.id, data.what);
      return { ok: true as const };
    } catch (error) {
      return callFailure(error);
    }
  });

/** The call of a planned one, to enter it like any other. */
export const planEnter = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await openCalls(context.userId);
      notTooFast(context.userId);
      return { ok: true as const, ...(await openPlan(sql, actor, data.id)) };
    } catch (error) {
      return callFailure(error);
    }
  });

export const callsInCalendar = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({ from: moment, to: moment })
      .refine(({ from, to }) => to - from <= 400 * 86_400_000)
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, asks } = await openPlans(context.userId);
      return { ok: true as const, ...(await plansInCalendar(sql, asks, data.from, data.to)) };
    } catch (error) {
      return callFailure(error);
    }
  });

export const callsCalendarShow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ shown: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await openCalls(context.userId);
      await showPlans(sql, context.userId, data.shown);
      return { ok: true as const };
    } catch (error) {
      return callFailure(error);
    }
  });

// ── Recording ────────────────────────────────────────────────────────────────

/** Where a recording may be kept: the person's vault and what they may write in. */
export const callPlaces = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const { sql } = await openCalls(context.userId, PERMISSION.callsRecord);
      const { places, folders } = await vaultChoices(sql, context.userId, "");
      return { ok: true as const, places, folders };
    } catch (error) {
      return callFailure(error);
    }
  });

export const callRecord = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        callId: id,
        shareId: id.nullable(),
        portfolioId: id.nullable(),
        title: z
          .string()
          .trim()
          .min(1)
          .max(MAX_CALL_NAME + 40),
      })
      .parse(input),
  )
  .handler(async ({ context, data: { callId, ...to } }) => {
    try {
      const { sql, actor } = await openCalls(
        context.userId,
        PERMISSION.callsRecord,
        PERMISSION.filesUpload,
      );
      notTooFast(context.userId);
      if (!recorderUrl()) throw new CallError("Esta instalación no tiene servicio de grabación.");
      // In the database a recording of an hour would weigh on everything else.
      if (blobBackend() !== "s3")
        throw new CallError("Para grabar hace falta el almacenamiento de archivos (MinIO o S3).");
      const recording = await startRecording(sql, actor, callId, to, callVault);
      await recordAudit(sql, {
        actorId: actor.id,
        actorName: actor.name,
        action: "call-recording",
        outcome: "ok",
        area: "Videollamadas",
        target: callId,
        detail: `Graba «${to.title}»`,
      });
      return { ok: true as const, recording };
    } catch (error) {
      return callFailure(error);
    }
  });

export const callStopRecord = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ callId: id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await openCalls(context.userId);
      await stopRecording(sql, context.userId, data.callId);
      return { ok: true as const };
    } catch (error) {
      return callFailure(error);
    }
  });

// ── Administration ───────────────────────────────────────────────────────────

export const callLimits = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    if (!allows(await readUserProfile(sql, context.userId), "security.manage"))
      return { ok: false as const };
    return { ok: true as const, limits: await readLimits(sql), warning: networkWarning() };
  });

export const saveCallLimits = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const whole = z.number().int().min(0).max(1_000_000);
    return z
      .object({ calls: whole, people: whole, total: whole, recordings: whole, mbps: whole })
      .parse(input);
  })
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, "security.manage")) return { ok: false as const, error: "Sin permiso." };
    await writeLimits(sql, data);
    const limits = await readLimits(sql);
    await logActivity(sql, {
      actorId: context.userId,
      actorName: profile.loginName || profile.displayName,
      area: "Seguridad",
      message:
        `Límites de las videollamadas: ${limits.calls} a la vez, ${limits.people} personas en cada una ` +
        `y ${limits.total} en total, ${limits.recordings} grabaciones, ${limits.mbps} Mbit/s`,
    });
    return { ok: true as const, limits };
  });
