import { isLightHub } from "../../domain/federation/light.ts";
import type { FederationMode } from "../../domain/federation/mode.ts";
import { PERMISSION } from "../../domain/permissions.ts";
import type { Sql } from "@/lib/db";
import { systemAdminIds } from "../profile.ts";

/**
 * The permissions of the federation in Grafito's roles. They exist only while its mode is on, so
 * an installation without it does not show permissions it cannot use, and only the system's
 * administrators give them (admin-ceiling.ts).
 */
const TRAVEL = [
  "federation.travel",
  "Entrar en otras instancias",
  "Ir a las instancias que se acepten, con su propia cuenta de aquí.",
] as const;
const SHARE = [
  PERMISSION.federationShare,
  "Compartir con otras instancias",
  "Compartir documentos y carpetas con personas de otras instancias, si su clasificación lo permite.",
] as const;
const PERMISSIONS: Record<FederationMode, readonly (readonly [string, string, string])[]> = {
  standalone: [],
  hub: [
    ["federation.view", "Ver la federación", "Ver las instancias, su estado y sus avisos."],
    [
      "federation.manage",
      "Administrar la federación",
      "Invitar, aprobar, suspender y revocar instancias, y decidir quién puede pedirles qué.",
    ],
    [
      "federation.operate",
      "Operar instancias",
      "Consultar y dar órdenes a las instancias que se le asignen.",
    ],
    [
      "federation.policies",
      "Escribir políticas",
      "Ver las instancias, escribir políticas, asignarlas y aprobar excepciones.",
    ],
    TRAVEL,
    SHARE,
  ],
  node: [
    [
      "federation.delegate",
      "Delegar en el Hub",
      "Elegir qué se delega en el Hub, aprobar lo que pide, suspenderlo y desvincularse.",
    ],
    TRAVEL,
    SHARE,
  ],
};

/** A light Hub has no documents to share. */
const permissionsOf = (mode: FederationMode) =>
  PERMISSIONS[mode].filter((item) => item !== SHARE || !isLightHub(process.env));

/** Adds those of the mode. The others stay with what was granted, and are not shown. */
export async function addPermissions(sql: Sql, mode: FederationMode): Promise<void> {
  for (const [index, [key, label, description]] of permissionsOf(mode).entries())
    await sql`
      insert into app_permission (key, label, description, area, sort)
      values (${key}, ${label}, ${description}, 'Federación', ${900 + index})
      on conflict (key) do update set label = excluded.label, description = excluded.description
    `;
}

export const shownPermission = (key: string, mode: FederationMode) =>
  !key.startsWith("federation.") || permissionsOf(mode).some(([mine]) => mine === key);

/** Who decides on a node, to be told that something waits. */
export async function peopleWhoDelegate(sql: Sql): Promise<string[]> {
  const rows = await sql<{ user_id: string }>`
    select m.user_id from app_user_role m join app_role_permission p on p.role_id = m.role_id
    where p.permission_key = 'federation.delegate'
  `;
  return [...new Set([...(await systemAdminIds(sql)), ...rows.map((row) => row.user_id)])];
}
