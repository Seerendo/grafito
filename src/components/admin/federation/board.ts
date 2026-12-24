import { useCallback, useEffect, useState } from "react";
import { intl } from "@/app/i18n";
import type { Capability } from "@/domain/federation/capabilities";

/** What the two screens of the federation (HubBoard and NodeBoard) share, besides shared.tsx. */

export const PRIMARY =
  "h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50";
export const PLAIN =
  "h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated disabled:opacity-50";
export const DANGER =
  "h-11 rounded-md border border-line px-4 text-sm text-danger hover:bg-elevated disabled:opacity-50";
export const FIELD = "h-11 w-full rounded-md border border-line bg-inset px-3 text-sm";

/** Other people and the other side change it too: read again while it is open. */
const EVERY_MS = 10_000;

export type Result = { ok: boolean; error?: string };

export function useBoard<T extends { ok: true }>(read: () => Promise<T | { ok: false }>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const answer = await read().catch(() => null);
    if (answer?.ok) setData(answer);
    else setError("No se pudo leer la federación.");
  }, [read]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, EVERY_MS);
    return () => clearInterval(timer);
  }, [load]);
  /** Does something and reads the state again. Null when it failed, with the reason on screen. */
  const run = async <R extends Result>(action: () => Promise<R>): Promise<R | null> => {
    setBusy(true);
    setError("");
    try {
      const result = await action();
      if (!result.ok) setError(result.error ?? "No se pudo guardar.");
      await load();
      return result.ok ? result : null;
    } catch {
      setError("No se pudo guardar.");
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { data, error, busy, run };
}

export const when = (ms: number) =>
  new Date(ms).toLocaleString(intl(), { dateStyle: "medium", timeStyle: "short" });

export const CAPABILITY_LABEL: Record<Capability, string> = {
  "federation.monitoring.read": "Ver el estado del servidor",
  "federation.storage.read": "Ver el espacio usado",
  "federation.services.read": "Ver los servicios",
  "federation.backups.read": "Ver las copias de seguridad",
  "federation.security.read": "Ver el estado de la seguridad",
  "federation.audit.read": "Ver la auditoría",
  "federation.users.read": "Ver usuarios (nombre y correo)",
  "federation.users.manage": "Administrar usuarios",
  "federation.roles.read": "Ver roles",
  "federation.roles.manage": "Administrar roles",
  "federation.organizations.read": "Ver organizaciones",
  "federation.organizations.manage": "Administrar organizaciones",
  "federation.workspaces.read": "Ver espacios de trabajo",
  "federation.workspaces.manage": "Administrar espacios de trabajo",
  "federation.policies.read": "Ver políticas",
  "federation.policies.manage": "Aplicar políticas",
};

export const SERVICE_LABEL: Record<string, string> = {
  grafo: "Grafo",
  latex: "LaTeX",
  correo: "Correo",
  videollamadas: "Videollamadas",
  minio: "Archivos (MinIO)",
  redis: "Redis",
  antivirus: "Antivirus",
};
