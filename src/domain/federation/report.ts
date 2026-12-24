import { z } from "zod";
import type { Capability } from "./capabilities.ts";

/**
 * What a node says of itself with each heartbeat: figures and states, never names, titles nor
 * messages. A section is only there when it is delegated; null inside it is "not known", which is
 * neither zero nor well.
 */

const bytes = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const percent = z.number().min(0).max(100);
const time = z.number().int().positive().max(8.64e15);
/** A value that cannot be is not known. */
const known = <T extends z.ZodType>(type: T) => type.nullable().catch(null);

const space = known(
  z.object({ total: bytes.min(1), used: bytes }).refine((item) => item.used <= item.total),
);
const copy = known(
  z.object({
    /** The last try, and how it went. */
    at: time,
    ok: z.boolean(),
    /** The last one that went well. */
    okAt: time.nullable(),
    encrypted: z.boolean(),
  }),
);

export const SERVICE_STATES = ["on", "off", "down"] as const;
export type ServiceState = (typeof SERVICE_STATES)[number];

const sections = {
  monitoring: z.object({
    cpu: known(percent),
    cores: known(z.number().int().min(1).max(65_536)),
    memory: space,
    uptime: known(z.number().int().nonnegative().max(1e10)),
  }),
  storage: z.object({ files: space, database: known(bytes) }),
  /** What is on, off, or on and not answering. */
  services: z
    .array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), state: z.enum(SERVICE_STATES) }))
    .max(40),
  backups: z.object({ database: copy, files: copy, check: copy }),
  security: z.object({
    people: known(z.number().int().nonnegative().max(1e9)),
    secondFactor: known(z.number().int().nonnegative().max(1e9)),
    fileEncryption: known(z.enum(["on", "off", "missing"])),
    antivirus: known(z.enum(SERVICE_STATES)),
  }),
};

/** A section that is not understood is left out, and the rest is taken. */
export const reportSchema = z.object({
  monitoring: sections.monitoring.optional().catch(undefined),
  storage: sections.storage.optional().catch(undefined),
  services: sections.services.optional().catch(undefined),
  backups: sections.backups.optional().catch(undefined),
  security: sections.security.optional().catch(undefined),
});
export type Report = z.infer<typeof reportSchema>;
export type ReportSection = keyof Report;

export const SECTION_CAPABILITY = {
  monitoring: "federation.monitoring.read",
  storage: "federation.storage.read",
  services: "federation.services.read",
  backups: "federation.backups.read",
  security: "federation.security.read",
} as const satisfies Record<ReportSection, Capability>;

export const SECTIONS = Object.keys(SECTION_CAPABILITY) as ReportSection[];

/** Only what is delegated: the node cuts before sending, and the Hub again before keeping. */
export function delegatedOnly(report: Report, delegated: Iterable<{ capability: string }>): Report {
  const given = new Set([...delegated].map((item) => item.capability));
  return Object.fromEntries(
    Object.entries(report).filter(
      ([section, value]) =>
        value !== undefined && given.has(SECTION_CAPABILITY[section as ReportSection]),
    ),
  );
}
