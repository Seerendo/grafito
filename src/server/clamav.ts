import {
  clamavDefaults,
  clamavEndpoint,
  parseClamavConfig,
  type ClamavConfig,
  infectedMessage,
  SCAN_LIMIT_BYTES,
  scanFailure,
  scanTooLarge,
  type ScanVerdict,
} from "@/domain/clamav";
import type { Sql } from "@/lib/db";
import { policyFloor } from "./policy-floor";
import { blobSize, deleteBlob, getBlob } from "./blobs";
import { clamCommand, scanBytes, type ClamdEndpoint } from "./clamd-socket";

export { scanBytes, type ClamdEndpoint };

/**
 * Server antivirus defaults to CLAMAV_HOST:CLAMAV_PORT, or Compose clamd at clamav:3310, until
 * settings are saved. Enabled
 * scans stream through INSTREAM (clamd-socket.ts); infection or scanner failure deletes the
 * object and rejects completion.
 */

const NUL = String.fromCharCode(0);

const KEYS = {
  enabled: "clamav_enabled",
  host: "clamav_host",
  port: "clamav_port",
  timeout: "clamav_timeout_seconds",
} as const;

export type ClamavSettings = ClamavConfig & { source: "saved" | "default" };

/** Installation scanner settings, enabled by default, and also when a policy of the Hub says so. */
export async function readClamavSettings(sql: Sql): Promise<ClamavSettings> {
  const [local, floor] = await Promise.all([readLocalClamav(sql), policyFloor(sql)]);
  return floor.antivirus ? scanning(local) : local;
}

/** On, at the address it has, or at the usual one. */
export function scanning(settings: ClamavSettings): ClamavSettings {
  if (settings.enabled) return settings;
  const { host, port } = settings.host ? settings : clamavDefaults(process.env);
  return { ...settings, enabled: true, host, port };
}

/** Those set here, without what a policy of the Hub asks for. */
export async function readLocalClamav(sql: Sql): Promise<ClamavSettings> {
  const rows = await sql<{ key: string; value: string }>`
    select key, value from app_setting
    where key in (${KEYS.enabled}, ${KEYS.host}, ${KEYS.port}, ${KEYS.timeout})
  `;
  const map = new Map(rows.map((row) => [row.key, row.value]));
  const defaults = clamavDefaults(process.env);
  if (!map.has(KEYS.enabled)) return { ...defaults, source: "default" };
  const parsed = parseClamavConfig({
    enabled: map.get(KEYS.enabled) === "1",
    host: map.get(KEYS.host) ?? "",
    port: Number(map.get(KEYS.port) ?? 3310),
    timeoutSeconds: Number(map.get(KEYS.timeout) ?? defaults.timeoutSeconds),
  });
  // Unreadable settings must not disable scanning; fall back to defaults.
  if (!parsed.ok) return { ...defaults, source: "default" };
  return { ...parsed.config, source: "saved" };
}

export async function writeClamavSettings(sql: Sql, config: ClamavConfig): Promise<void> {
  const pairs: [string, string][] = [
    [KEYS.enabled, config.enabled ? "1" : "0"],
    [KEYS.host, config.host],
    [KEYS.port, String(config.port)],
    [KEYS.timeout, String(config.timeoutSeconds)],
  ];
  for (const [key, value] of pairs) {
    await sql`
      insert into app_setting (key, value) values (${key}, ${value})
      on conflict (key) do update set value = excluded.value
    `;
  }
}

export type ScanBlock = { status: number; message: string; signature: string; detail: string };

/** Whether a file of this size could not be checked: said before it is uploaded. */
export async function tooLargeToScan(sql: Sql, bytes: number): Promise<boolean> {
  return bytes > SCAN_LIMIT_BYTES && clamavEndpoint(await readClamavSettings(sql)) !== null;
}

const UNREADABLE = "El antivirus no pudo leer el archivo. La subida se canceló.";

/**
 * null means the object may remain because scanning is disabled or clean. Otherwise return the
 * reason after deleting it.
 */
export async function blockUnsafeBlob(sql: Sql, key: string): Promise<ScanBlock | null> {
  const settings = await readClamavSettings(sql);
  const endpoint = clamavEndpoint(settings);
  if (!endpoint) return null;
  const size = await blobSize(sql, key);
  if (size !== null && size > SCAN_LIMIT_BYTES) {
    await deleteBlob(sql, key).catch(() => undefined);
    return { status: 413, message: scanTooLarge(), signature: "", detail: `${size} bytes` };
  }
  const blob = await getBlob(sql, key);
  if (!blob) {
    await deleteBlob(sql, key).catch(() => undefined);
    return {
      status: 503,
      message: UNREADABLE,
      signature: "",
      detail: "no se pudo leer el archivo",
    };
  }
  // Read as it is sent: a large file is never whole in memory. One that cannot be read to the
  // end is not a clean one.
  let unread = false;
  const { body } = blob;
  const contents = async function* () {
    try {
      yield* body as unknown as AsyncIterable<Uint8Array>;
    } catch (error) {
      unread = true;
      throw error;
    }
  };
  let reply: { verdict: ScanVerdict; signature: string; detail: string };
  try {
    reply = await scanBytes(
      body instanceof Uint8Array ? body : contents(),
      endpoint,
      settings.timeoutSeconds * 1000,
    );
  } catch (error) {
    reply = {
      verdict: "error",
      signature: "",
      detail: error instanceof Error ? error.message : "sin conexión",
    };
  }
  if (reply.verdict === "clean") return null;
  await deleteBlob(sql, key).catch(() => undefined);
  if (reply.verdict === "infected") {
    return {
      status: 422,
      message: infectedMessage(reply.signature),
      signature: reply.signature,
      detail: reply.detail,
    };
  }
  if (unread) return { status: 503, message: UNREADABLE, signature: "", detail: reply.detail };
  return { ...scanFailure(reply.detail), signature: "", detail: reply.detail };
}

export async function probeClamd(sql: Sql): Promise<"off" | "up" | "down"> {
  const settings = await readClamavSettings(sql);
  return pingEndpoint(clamavEndpoint(settings));
}

/** Probe clamd without persisting settings; off means no configured host. */
export async function pingEndpoint(endpoint: ClamdEndpoint | null): Promise<"off" | "up" | "down"> {
  if (!endpoint) return "off";
  try {
    const text = await clamCommand(endpoint, Buffer.from(`zPING${NUL}`), 4000);
    return text.includes("PONG") ? "up" : "down";
  } catch {
    return "down";
  }
}
