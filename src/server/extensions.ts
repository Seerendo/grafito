import type { Sql } from "@/lib/db";
import { isLightHub } from "@/domain/federation/light";
import { canSwitch, extensionActive as activeFor } from "@/domain/extensions";
import { grafeno, grafenoProblem, grafenoReachable } from "./graph/grafeno";
import { latexUrl } from "./latex";
import { livekit, livekitUrl } from "./livekit";

/**
 * Extensions (the app_plugin table). An extension that needs a service is checked before it can
 * be turned on, and only runs while the check passes: Grafo needs Grafeno, LaTeX the latex
 * service, Correo the mail-sync worker, Videollamadas LiveKit. One that is on but loses its service is paused, not turned off, and runs again when
 * the service answers; its background work (graph sync) picks up where it stopped. Mermaid,
 * Vínculos and Git need no service of their own.
 */

export type ExtensionCheck = {
  /** The check passed (or the extension needs no service). */
  ok: boolean;
  /** Needs a service at all. */
  service: boolean;
  /** Why it failed, for the administrator. */
  detail: string;
  /** Its service was never set up here, which is not the same as down. */
  absent?: boolean;
};

const CACHE_MS = 10_000;
const PROBE_MS = 3_000;
const cache = new Map<string, { at: number; check: ExtensionCheck }>();
const asking = new Map<string, Promise<ExtensionCheck>>();

const NO_SERVICE: ExtensionCheck = { ok: true, service: false, detail: "" };

async function health(url: string | null, what: string): Promise<ExtensionCheck> {
  if (!url)
    return { ok: false, service: true, detail: `${what} no está configurado.`, absent: true };
  try {
    const response = await fetch(`${url.replace(/\/+$/, "")}/health`, {
      signal: AbortSignal.timeout(PROBE_MS),
    });
    return response.ok
      ? { ok: true, service: true, detail: "" }
      : { ok: false, service: true, detail: `${what} respondió ${response.status}.` };
  } catch {
    return { ok: false, service: true, detail: `${what} no responde.` };
  }
}

async function probe(id: string): Promise<ExtensionCheck> {
  switch (id) {
    case "grafo": {
      if (!grafeno())
        return { ok: false, service: true, detail: "Grafeno no está configurado.", absent: true };
      const ok = await grafenoReachable();
      return { ok, service: true, detail: ok ? "" : grafenoProblem() || "Grafeno no responde." };
    }
    case "latex":
      return health(latexUrl(), "El compilador de LaTeX");
    case "correo":
      return mailWorkerCheck();
    case "videollamadas":
      return callsCheck();
    default:
      return NO_SERVICE;
  }
}

/** LiveKit answers to whoever has its key: a room list says it runs and that the key is the same. */
async function callsCheck(): Promise<ExtensionCheck> {
  if (!livekitUrl())
    return { ok: false, service: true, detail: "LiveKit no está configurado.", absent: true };
  return livekit.rooms().then(
    () => ({ ok: true, service: true, detail: "" }),
    () => ({ ok: false, service: true, detail: "LiveKit no responde." }),
  );
}

/** The mail-sync worker writes a heartbeat every 10 s; one within the last minute counts. */
async function mailWorkerCheck(): Promise<ExtensionCheck> {
  try {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const rows = await sql<{ at: unknown }>`select max(beat_at) as at from mail_worker`;
    const at = Number(rows[0]?.at ?? 0);
    return at > Date.now() - 60_000
      ? { ok: true, service: true, detail: "" }
      : {
          ok: false,
          service: true,
          detail: "El servicio mail-sync no está en marcha.",
          absent: at === 0,
        };
  } catch {
    return { ok: false, service: true, detail: "El servicio mail-sync no está en marcha." };
  }
}

/**
 * The extension's check, at most every 10 s unless `fresh`. Those who ask at once share it:
 * looking up the name of a service that is stopped holds a thread of Node for seconds, and
 * with all of them held nothing else gets to the database.
 */
export async function checkExtension(id: string, fresh = false): Promise<ExtensionCheck> {
  const hit = cache.get(id);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.check;
  let check = asking.get(id);
  if (!check) {
    check = probe(id)
      .then((found) => {
        cache.set(id, { at: Date.now(), check: found });
        return found;
      })
      .finally(() => asking.delete(id));
    asking.set(id, check);
  }
  return check;
}

function flag(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1;
}

/** Turned on by an administrator (an extension without a row is on). */
/** Whether an extension is switched on, asked on every request of its module: kept 5 s. */
const CHOSEN_MS = 5_000;
const chosen = new Map<string, { at: number; on: boolean }>();

export async function extensionChosen(sql: Sql, id: string): Promise<boolean> {
  if (isLightHub(process.env)) return false;
  const hit = chosen.get(id);
  if (hit && Date.now() - hit.at < CHOSEN_MS) return hit.on;
  const rows = await sql<{ enabled: unknown }>`
    select enabled from app_plugin where id = ${id} limit 1
  `;
  const on = !rows[0] || flag(rows[0].enabled);
  chosen.set(id, { at: Date.now(), on });
  return on;
}

/** After an extension is switched, the next request asks again. */
export function forgetExtensionChoice(id?: string): void {
  if (id) chosen.delete(id);
  else chosen.clear();
}

/** On and its service answering: what the app goes by. */
export async function extensionActive(sql: Sql, id: string): Promise<boolean> {
  return activeFor(await extensionChosen(sql, id), await checkExtension(id));
}

export type ExtensionState = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  builtIn: boolean;
  check: ExtensionCheck;
  /** enabled and the check passed. */
  active: boolean;
};

export async function readExtensions(sql: Sql, fresh = false): Promise<ExtensionState[]> {
  // It has none, and asking the services that are not there takes seconds.
  if (isLightHub(process.env)) return [];
  const rows = await sql<{
    id: string;
    name: string;
    description: string;
    enabled: unknown;
    built_in: unknown;
  }>`select id, name, description, enabled, built_in from app_plugin order by name`;
  return Promise.all(
    rows.map(async (row) => {
      const check = await checkExtension(row.id, fresh);
      const enabled = flag(row.enabled);
      return {
        id: row.id,
        name: row.name,
        description: row.description,
        enabled,
        builtIn: flag(row.built_in),
        check,
        active: activeFor(enabled, check),
      };
    }),
  );
}

/**
 * Turn an extension on or off. Turning it on runs the check first and refuses when it fails;
 * turning it off always works.
 */
export async function setExtension(
  sql: Sql,
  id: string,
  enabled: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const rows = await sql<{ id: string }>`select id from app_plugin where id = ${id} limit 1`;
  if (!rows[0]) return { ok: false, error: "Esa extensión no existe." };
  if (enabled) {
    const check = await checkExtension(id, true);
    if (!canSwitch(false, check))
      return { ok: false, error: check.detail || "La comprobación falló." };
  }
  await sql`update app_plugin set enabled = ${enabled} where id = ${id}`;
  forgetExtensionChoice(id);
  return { ok: true };
}
