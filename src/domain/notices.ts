import type { WindowView } from "./vault/windows";

/**
 * What happened that concerns a person and is told in the bell of the taskbar. Editing a document
 * never is: it would tell all day long.
 */

export const NOTICE_KINDS = [
  "share",
  "taken",
  "form",
  "transfer",
  "calendar",
  "comment",
  "mention",
  "group",
  "backup",
  "backup-given",
  "recording",
  "recording-cut",
  "recording-lost",
  "call-planned",
  "call-moved",
  "call-off",
  "call-out",
  "call-soon",
  "federation",
  "update-new",
  "update-soon",
  "update-now",
  "invite",
  "joined",
  "project",
  "work-assigned",
  "work-state",
  "work-approval",
  "work-planned",
  "work-approved",
  "work-rejected",
  "work-dates",
  "work-due",
  "work-due-many",
  "work-late",
  "work-late-many",
  "work-blocked",
  "work-free",
  "work-rule",
  "work-rule-paused",
  "stock-low",
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** What a click opens. An item is looked up for whoever clicks: they may have lost the access. */
export type NoticeTarget =
  | { item: { kind: "document" | "portfolio"; ownerId: string; id: string } }
  | { view: WindowView }
  | { href: string };

export type Notice = {
  id: string;
  kind: NoticeKind;
  /** Who did it. */
  actor: string;
  /** The document, the group or whatever it is about. */
  title: string;
  /** The hour of what is told, to be said in that of whoever reads. */
  when?: number;
  conversationId: string | null;
  at: number;
  read: boolean;
};

const SAYS: Record<NoticeKind, string> = {
  share: "{0} compartió contigo «{1}»",
  taken: "{0} ya puede abrir «{1}»",
  form: "{0} te envió el formulario «{1}»",
  transfer: "{0} te transfirió «{1}»",
  calendar: "{0} compartió contigo el calendario «{1}»",
  comment: "{0} comentó en «{1}»",
  mention: "{0} te mencionó en «{1}»",
  group: "{0} te añadió al grupo «{1}»",
  backup: "{0} pide guardar una copia de «{1}»",
  "backup-given": "{0} te autorizó a guardar una copia de «{1}»",
  recording: "La grabación «{1}» está guardada",
  "recording-cut": "La grabación «{1}» se detuvo antes de tiempo. Lo grabado está guardado",
  "recording-lost": "No se pudo guardar la grabación «{1}»",
  "call-planned": "{0} te convoca a la videollamada «{1}»: {2}",
  "call-moved": "{0} cambió la hora de la videollamada «{1}»: {2}",
  "call-off": "{0} canceló la videollamada «{1}»: {2}",
  "call-out": "Ya no estás entre los convocados a la videollamada «{1}»: {2}",
  "call-soon": "La videollamada «{1}» va a empezar: {2}",
  federation: "Federación: revisa «{1}»",
  "update-new": "Hay una versión nueva de Grafito: {1}",
  "update-soon": "Mañana toca actualizar Grafito a la versión {1}",
  "update-now": "Es la hora de actualizar Grafito a la versión {1}",
  invite: "{0} te invita a conversar",
  joined: "{0} aceptó tu invitación a conversar",
  project: "{0} te añadió al proyecto «{1}»",
  "work-assigned": "{0} te asignó «{1}»",
  "work-state": "{0} cambió el estado de «{1}»",
  "work-approval": "{0} pide tu aprobación en «{1}»",
  "work-planned": "{0} cambió las fechas de tu trabajo en «{1}»",
  "work-approved": "{0} aprobó «{1}»",
  "work-rejected": "{0} rechazó lo que se pedía en «{1}»",
  "work-dates": "{0} cambió las fechas de «{1}»",
  "work-due": "Mañana vence «{1}»",
  "work-due-many": "Mañana vencen {1} paquetes tuyos",
  "work-late": "Se ha pasado la fecha de «{1}»",
  "work-late-many": "Se ha pasado la fecha de {1} paquetes tuyos",
  "work-blocked": "«{1}» tiene que esperar a otro paquete",
  "work-free": "«{1}» ya no espera a ningún otro",
  "work-rule": "{0} avisa de «{1}»",
  "work-rule-paused": "Se ha parado la regla «{1}». Mira por qué en las reglas del proyecto",
  "stock-low": "«{1}» está por debajo de su mínimo",
};

/** The sentence of a notice, to be translated with its values. */
export function noticeText(
  notice: Pick<Notice, "kind" | "actor" | "title" | "when">,
  hour: (at: number) => string = (at) => new Date(at).toISOString(),
): {
  text: string;
  values: Record<string, string>;
} {
  // Between two people there is no name to give.
  if (notice.kind === "mention" && !notice.title)
    return { text: "{0} te mencionó", values: { 0: notice.actor } };
  return {
    text: SAYS[notice.kind],
    values: {
      0: notice.actor,
      1: notice.title,
      ...(notice.when ? { 2: hour(notice.when) } : {}),
    },
  };
}

/** How many there are, as it is written on an icon. */
export const countLabel = (count: number): string => (count > 99 ? "+99" : String(count));
