/**
 * Interpret clamd INSTREAM responses and decide whether to accept a file. Socket handling lives
 * in server/clamav.ts.
 */

export type ScanVerdict = "clean" | "infected" | "error";

/** clamd cannot check a file of 2 GB or more whatever its settings; docker-compose.yml sets it to this. */
export const SCAN_LIMIT_BYTES = 2000 * 1024 * 1024;

export function scanTooLarge(name?: string): string {
  return name
    ? `«${name}» pasa de 2000 MB, lo máximo que puede analizar el antivirus.`
    : "El archivo pasa de 2000 MB, lo máximo que puede analizar el antivirus. No se guardó.";
}

const NUL = String.fromCharCode(0);

/** stream: OK means clean; stream: <signature> FOUND means infected; anything else is a failure. */
export function parseClamdReply(raw: string): {
  verdict: ScanVerdict;
  signature: string;
  detail: string;
} {
  const line = raw.split(NUL).join("").trim();
  const found = /:\s*(.+)\s+FOUND$/i.exec(line);
  // With AlertExceedsMax, clamd reports a file it stopped reading at one of its limits (size,
  // time, files inside an archive) as a match: it is not a threat, but it was not checked either.
  if (found && /^Heuristics\.Limits\.Exceeded/i.test(found[1] ?? ""))
    return { verdict: "error", signature: "", detail: line };
  if (found) return { verdict: "infected", signature: (found[1] ?? "").trim(), detail: line };
  if (/:\s*OK$/i.test(line)) return { verdict: "clean", signature: "", detail: line };
  return { verdict: "error", signature: "", detail: line || "Sin respuesta del antivirus." };
}

/** What the person reads when the antivirus finds something; the file is not kept. */
export function infectedMessage(signature: string): string {
  return `El antivirus detectó una amenaza (${signature || "sin nombre"}). El archivo no se guardó.`;
}

/**
 * A scan that did not finish: the file is not kept either, but the reason differs. Too large
 * for clamd's StreamMaxLength is 413; a timeout or an unreachable clamd is 503.
 */
export function scanFailure(detail: string): { status: number; message: string } {
  if (/size limit exceeded/i.test(detail))
    return {
      status: 413,
      message: "El archivo es más grande de lo que el antivirus puede analizar. No se guardó.",
    };
  if (/Heuristics\.Limits\.Exceeded/i.test(detail))
    return {
      status: 413,
      message: "El antivirus no pudo analizar el archivo completo. No se guardó.",
    };
  if (/a tiempo|timed? ?out/i.test(detail))
    return {
      status: 503,
      message: "El antivirus no terminó de analizar el archivo a tiempo. No se guardó.",
    };
  return {
    status: 503,
    message: "El antivirus no está disponible. No se guardó el archivo.",
  };
}

/**
 * Allow files when scanning is disabled or returns clean. Reject infected files and scanner
 * failures without retaining the object.
 */
export function scanDecision(
  configured: boolean,
  verdict: ScanVerdict | "off",
): "allow" | "reject" {
  if (!configured || verdict === "off" || verdict === "clean") return "allow";
  return "reject";
}

/** Settings persisted by security administration. */
export type ClamavConfig = {
  enabled: boolean;
  host: string;
  port: number;
  timeoutSeconds: number;
};

/** Compose scanner address used until settings are saved. */
export const DEFAULT_CLAMAV: ClamavConfig = {
  enabled: true,
  host: "clamav",
  port: 3310,
  timeoutSeconds: 300,
};

/**
 * The defaults with the address an installation gives in CLAMAV_HOST and CLAMAV_PORT, where the
 * scanner is not Compose's. An address that is not valid is ignored, never a reason to stop
 * scanning.
 */
export function clamavDefaults(env: Record<string, string | undefined>): ClamavConfig {
  const host = env.CLAMAV_HOST?.trim();
  const port = env.CLAMAV_PORT?.trim();
  if (!host && !port) return DEFAULT_CLAMAV;
  const parsed = parseClamavConfig({
    ...DEFAULT_CLAMAV,
    ...(host ? { host } : {}),
    ...(port ? { port: Number(port) } : {}),
  });
  return parsed.ok ? parsed.config : DEFAULT_CLAMAV;
}

const HOSTNAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** Hostname or IPv4 address; empty is valid only when scanning is disabled. */
export function parseClamavConfig(
  input: ClamavConfig,
): { ok: true; config: ClamavConfig } | { ok: false; error: string } {
  const host = input.host.trim();
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
    return { ok: false, error: "El puerto tiene que estar entre 1 y 65535." };
  }
  if (
    !Number.isInteger(input.timeoutSeconds) ||
    input.timeoutSeconds < 5 ||
    input.timeoutSeconds > 900
  ) {
    return { ok: false, error: "El tiempo de espera tiene que estar entre 5 y 900 segundos." };
  }
  if (host && !HOSTNAME.test(host) && !IPV4.test(host)) {
    return { ok: false, error: "El servidor no es un nombre o una dirección válidos." };
  }
  if (input.enabled && !host) return { ok: false, error: "Escribe el servidor del antivirus." };
  return {
    ok: true,
    config: {
      enabled: input.enabled,
      host,
      port: input.port,
      timeoutSeconds: input.timeoutSeconds,
    },
  };
}

/** null means scanning is unnecessary. */
export function clamavEndpoint(config: ClamavConfig): { host: string; port: number } | null {
  if (!config.enabled || !config.host) return null;
  return { host: config.host, port: config.port };
}
