import { useCallback, useEffect, useState } from "react";
import { intl } from "@/app/i18n";
import type { Capability } from "@/domain/federation/capabilities";
import type { OperationName, OperationState } from "@/domain/federation/operations";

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
  "federation.updates.request": "Pedir que se actualice",
};

export const OPERATION_LABEL: Record<OperationName, string> = {
  "users.list": "Consulta de usuarios",
  "roles.list": "Consulta de roles",
  "organizations.list": "Consulta de organizaciones",
  "workspaces.list": "Consulta de espacios de trabajo",
  "audit.list": "Consulta de la auditoría",
  "users.create": "Crear usuario",
  "users.update": "Cambiar usuario",
  "users.delete": "Eliminar usuario",
  "roles.create": "Crear rol",
  "roles.rename": "Renombrar rol",
  "roles.permissions": "Cambiar los permisos de un rol",
  "roles.delete": "Eliminar rol",
  "organizations.create": "Crear organización",
  "organizations.rename": "Renombrar organización",
  "organizations.move": "Mover organización",
  "organizations.member": "Cambiar las personas de una organización",
  "organizations.delete": "Eliminar organización",
  "workspaces.create": "Crear espacio de trabajo",
  "workspaces.limit": "Cambiar el límite de un espacio de trabajo",
  "updates.request": "Petición de actualizar",
};

export const STATE_LABEL: Record<OperationState, string> = {
  pending: "En espera de la instancia",
  dispatched: "Enviada",
  acknowledged: "Recibida",
  awaiting_approval: "Espera aprobación allí",
  running: "En curso",
  succeeded: "Hecha",
  failed: "Falló",
  rejected: "Rechazada",
  expired: "Venció",
  cancelled: "Cancelada",
  unknown: "Sin confirmar: compruébalo en la instancia",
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

const two = (value: number) => String(value).padStart(2, "0");
/** As the fields of date and time want it, in the time of whoever looks. */
export const localDay = (at: number) => {
  const day = new Date(at);
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
};
export const localTime = (at: number) => {
  const day = new Date(at);
  return `${localDay(at)}T${two(day.getHours())}:${two(day.getMinutes())}`;
};
/** Tomorrow at ten in the night: only where the choice starts. */
export const tomorrowNight = () => {
  const day = new Date();
  day.setDate(day.getDate() + 1);
  day.setHours(22, 0, 0, 0);
  return localTime(+day);
};

/** Two builds may say the same version: the last migration of each tells which one is older. */
export const besideHub = (data: string, own: string): string | null =>
  !data || !own
    ? null
    : data === own
      ? null
      : data < own
        ? "anterior al de este Hub"
        : "posterior al de este Hub";
