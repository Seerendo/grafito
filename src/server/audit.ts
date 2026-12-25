import type { Sql } from "@/lib/db";
import { clampRetentionDays } from "../domain/audit-export.ts";
import { policyFloor } from "./policy-floor.ts";

/**
 * Structured server audit records actor, action, outcome and target. Administration changes
 * also retain the existing short app_log.
 */

export type AuditInput = {
  actorId?: string | null;
  actorName?: string;
  action: string;
  outcome: "ok" | "denied" | "error";
  area: string;
  target?: string;
  detail?: string;
  ip?: string;
};

const SWEEP_MS = 10 * 60 * 1000;
let sweptAt = 0;

function clip(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/**
 * The address the gateway saw: the last X-Forwarded-For hop, which nginx appends. The first one
 * is whatever the client wrote, so lockouts keyed on it could be dodged (GRAF-12).
 */
export function requestIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const last = forwarded
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .pop();
  return (last || request.headers.get("x-real-ip") || "").slice(0, 80);
}

/** Record an event without passwords or file contents. */
export async function recordAudit(sql: Sql, input: AuditInput): Promise<void> {
  await sql`
    insert into audit_event (id, actor_id, actor_name, action, outcome, area, target, detail, ip)
    values (
      ${crypto.randomUUID()},
      ${input.actorId ?? null},
      ${clip(input.actorName ?? "", 120)},
      ${clip(input.action, 40)},
      ${input.outcome},
      ${clip(input.area, 40)},
      ${clip(input.target ?? "", 300)},
      ${clip(input.detail ?? "", 500)},
      ${clip(input.ip ?? "", 80)}
    )
  `;
  await sweepAudit(sql);
}

/** Denied events kept per address and minute: a flood of attempts must not fill the table. */
const DENIED_PER_MINUTE = 30;
const deniedBy = new Map<string, { since: number; count: number }>();

function deniedTooOften(ip: string): boolean {
  const now = Date.now();
  const entry = deniedBy.get(ip);
  if (!entry || now - entry.since > 60_000) {
    if (deniedBy.size > 5000) deniedBy.clear();
    deniedBy.set(ip, { since: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > DENIED_PER_MINUTE;
}

/**
 * Record an access event (a download, a refusal, an assistant's call) without making the request
 * wait or fail. With only actorId, the person's name is looked up.
 */
export function noteAccess(sql: Sql, input: AuditInput): void {
  if (input.outcome === "denied" && deniedTooOften(input.ip ?? "")) return;
  void (async () => {
    let actorName = input.actorName ?? "";
    if (!actorName && input.actorId) {
      const rows = await sql<{ name: string }>`
        select coalesce(nullif(m.login_name, ''), u.name) as name from "user" u
        left join app_user_role m on m.user_id = u.id where u.id = ${input.actorId} limit 1
      `;
      actorName = rows[0]?.name ?? "";
    }
    await recordAudit(sql, { ...input, actorName });
  })().catch((error) => console.error("[audit]", error instanceof Error ? error.name : "error"));
}

/** Only the first request of a download counts: players and viewers ask for the rest in ranges. */
export function startsDownload(request: Request): boolean {
  const range = request.headers.get("range");
  return !range || /^bytes=0-/.test(range.trim());
}

/** Write both short-log and audit entries for administration changes. */
export async function logActivity(
  sql: Sql,
  input: { actorName: string; area: string; message: string; actorId?: string | null },
): Promise<void> {
  await sql`
    insert into app_log (id, actor, area, message)
    values (${crypto.randomUUID()}, ${input.actorName}, ${input.area}, ${input.message})
  `;
  await recordAudit(sql, {
    actorId: input.actorId,
    actorName: input.actorName,
    action: "admin",
    outcome: "ok",
    area: input.area,
    detail: input.message,
  });
}

export async function retentionDays(sql: Sql): Promise<number> {
  const [local, floor] = await Promise.all([localRetentionDays(sql), policyFloor(sql)]);
  return Math.max(local, floor.audit ?? local);
}

/** Those set here, without what a policy of the Hub asks for. */
export async function localRetentionDays(sql: Sql): Promise<number> {
  const rows = await sql<{
    value: string;
  }>`select value from app_setting where key = 'audit_retention_days' limit 1`;
  const parsed = Number(rows[0]?.value);
  return clampRetentionDays(parsed) ?? 365;
}

export async function setRetentionDays(sql: Sql, days: number): Promise<void> {
  await sql`
    insert into app_setting (key, value) values ('audit_retention_days', ${String(days)})
    on conflict (key) do update set value = excluded.value
  `;
  sweptAt = 0;
  await sweepAudit(sql);
}

/** Prune expired audit entries at most every ten minutes per process. */
export async function sweepAudit(sql: Sql, force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - sweptAt < SWEEP_MS) return;
  sweptAt = now;
  const days = await retentionDays(sql);
  await sql`delete from audit_event where at < now() - ${`${days} days`}::interval`;
}
