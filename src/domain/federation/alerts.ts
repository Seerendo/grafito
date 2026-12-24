import type { Report } from "./report.ts";
import type { TrustState } from "./trust.ts";

/** What on a node needs a person. It is worked out from its state, and ends when the cause does. */

export const ALERT_KINDS = [
  "duplicate",
  "approve",
  "offline",
  "key",
  "disk",
  "backup",
  "service",
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
/** `detail`: the services down, or which part of the backups. */
export type Alert = { kind: AlertKind; detail: string };

export const DISK_PERCENT = 90;
/** Two days without a copy that went well: the usual one is daily. */
export const BACKUP_HOURS = 48;

/** How long the cause lasts before the bell rings: a service that restarts is not news. */
export const PATIENCE_SECONDS: Record<AlertKind, number> = {
  duplicate: 0,
  approve: 0,
  offline: 0,
  key: 0,
  disk: 180,
  backup: 0,
  service: 180,
};

export function alertsOf(
  node: {
    trust: TrustState;
    reason: string;
    seenAt: number | null;
    report: Report | null;
  },
  now: number,
  offlineSeconds: number,
): Alert[] {
  if (node.reason === "duplicate" && node.trust === "suspended")
    return [{ kind: "duplicate", detail: "" }];
  if (node.trust === "enrolling") return [{ kind: "approve", detail: "" }];
  // Suspended, or gone: somebody already knows.
  if (node.trust !== "active") return [];
  // What it said before is old: that it is silent is what matters.
  if (node.seenAt !== null && now - node.seenAt > offlineSeconds * 1000)
    return [{ kind: "offline", detail: "" }];
  const { report } = node;
  if (!report) return [];
  const alerts: Alert[] = [];
  if (report.security?.fileEncryption === "missing") alerts.push({ kind: "key", detail: "" });
  const files = report.storage?.files;
  if (files && (files.used / files.total) * 100 >= DISK_PERCENT)
    alerts.push({ kind: "disk", detail: "" });
  if (report.backups) {
    const { database, files: copies, check } = report.backups;
    const old = (copy: typeof database) =>
      copy !== null && (copy.okAt === null || now - copy.okAt > BACKUP_HOURS * 3_600_000);
    const bad = [
      old(database) && "database",
      old(copies) && "files",
      check?.ok === false && "check",
    ].filter(Boolean);
    if (bad.length) alerts.push({ kind: "backup", detail: bad.join(",") });
  }
  const down = new Set(
    report.services?.filter((item) => item.state === "down").map((item) => item.id),
  );
  if (report.security?.antivirus === "down") down.add("antivirus");
  if (down.size) alerts.push({ kind: "service", detail: [...down].sort().join(",") });
  return alerts;
}
