/**
 * Somebody of another instance, here (docs/FEDERATION-PEOPLE-DESIGN.md, 6). They have the role of
 * their instance, which its administrators change within this list; the database refuses the rest
 * (migrations/0094_federation_people.sql, 0137).
 */

/** Where their accounts come from (app_user_role.source). */
export const GUEST_SOURCE = "federation";

const PREFIX = "guest:";
export const guestRole = (instanceId: string) => `${PREFIX}${instanceId}`;
export const isGuestRole = (roleId: string) => roleId.startsWith(PREFIX);

/** What is allowed, so that a permission added tomorrow stays out until somebody decides it. */
export const GUEST_PERMISSIONS: readonly string[] = [
  "notes.read",
  "notes.create",
  "notes.edit",
  "notes.delete",
  "files.upload",
  "files.download",
  "graph.view",
  "calendar.use",
  "chat.use",
  "calls.use",
  "tables.use",
  "apps.use",
  "office.use",
  "signatures.use",
  "drawings.use",
  "latex.use",
  "discovery.use",
];
/** What their role has when it is made. */
export const GUEST_START: readonly string[] = ["notes.read", "files.download"];

export const GUEST_LIMIT = "Las personas de otras instancias no pueden tener ese permiso.";
export const GUEST_ROLE = "El rol de otra instancia es solo para su gente.";
export const GUEST_ACCOUNT =
  "Esa cuenta es de otra instancia: su nombre y su rol no se cambian aquí.";

/** How they are shown: the name they bring, and where they come from, which they cannot write. */
export function guestName(name: string, instance: string): string {
  const plain = (text: string) =>
    text
      .replace(/[\p{C}·]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80)
      .trim();
  return `${plain(name) || "—"} · ${plain(instance) || "—"}`;
}
