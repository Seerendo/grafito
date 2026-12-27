import {
  AlertTriangle,
  Bug,
  CircleDot,
  Diamond,
  FileCheck,
  Flame,
  Inbox,
  Layers,
  ListChecks,
  Package,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { onChatEvent } from "@/app/chat/live";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import type { ChatEvent } from "@/domain/chat";
import {
  PACKAGE_COLUMN,
  RELATION_KINDS,
  RELATIONS,
  isMutual,
  type PackageField,
  type PersonRole,
  type Purpose,
  type RelationKind,
} from "@/domain/projects/package";

/** How the work packages are named and shown, for all their screens. */

const ICONS: Record<string, LucideIcon> = {
  task: ListChecks,
  phase: Layers,
  milestone: Diamond,
  deliverable: Package,
  requirement: FileCheck,
  bug: Bug,
  incident: Flame,
  request: Inbox,
  risk: AlertTriangle,
};
export const iconOf = (icon: string): LucideIcon => ICONS[icon] ?? CircleDot;

export const SHOWS = { open: "Abiertos", all: "Todos", trash: "Papelera" } as const;
export type Show = keyof typeof SHOWS;

export const PERSON_LABEL: Record<PersonRole, string> = {
  collaborator: "Colaboradores",
  reviewer: "Revisores",
  approver: "Aprobadores",
  watcher: "Le siguen",
};

export const PURPOSE_LABEL: Record<Purpose, string> = {
  reference: "De referencia",
  evidence: "Evidencia",
  deliverable: "Entregable",
};

export const FIELD_LABEL: Record<PackageField | "statusId" | "ref", string> = {
  title: "Título",
  description: "Descripción",
  acceptance: "Criterios de aceptación",
  typeId: "Tipo",
  parentId: "Dentro de",
  priorityId: "Prioridad",
  severityId: "Gravedad",
  resolutionId: "Resolución",
  assigneeId: "Asignado",
  responsibleId: "Responsable",
  teamId: "Equipo",
  classification: "Clasificación",
  startDate: "Empieza",
  endDate: "Termina",
  deadline: "Fecha límite",
  labels: "Etiquetas",
  statusId: "Estado",
  ref: "Referencia",
};

const BY_COLUMN = new Map(
  Object.entries(PACKAGE_COLUMN).map(([field, column]) => [column as string, field]),
);
/** A field of a package from its name or its column; the server speaks of both. */
export const fieldOf = (name: string): string => BY_COLUMN.get(name) ?? name;
export const fieldLabel = (name: string): string =>
  FIELD_LABEL[fieldOf(name) as keyof typeof FIELD_LABEL] ?? name;

/** Every name of a relation, from both ends; one that reads the same both ways, once. */
export const RELATION_CHOICES = RELATION_KINDS.flatMap((kind: RelationKind) =>
  (isMutual(kind) ? [false] : [false, true]).map((back) => ({
    value: `${kind}:${back ? 1 : 0}`,
    kind,
    back,
    label: RELATIONS[kind][back ? 1 : 0],
  })),
);

/** What a server function answers when it fails. */
export type Failure = {
  ok: false;
  error: string;
  code: string;
  fields: { field: string; message: string; vars?: Record<string, string | number> }[];
};
export const failed = (answer: { ok: boolean } | null): Failure =>
  answer && !answer.ok
    ? (answer as Failure)
    : { ok: false, error: "No se pudo completar.", code: "failed", fields: [] };

/** Do something that only needs saying when it fails. */
export async function tried(call: Promise<{ ok: boolean }>): Promise<boolean> {
  const answer = await call.catch(() => null);
  if (!answer?.ok) toast(t(failed(answer).error), "danger");
  return answer?.ok === true;
}

type WorkEvent = Extract<ChatEvent, { type: "work" }>;
/** How long a change waits for others that come with it before the screen reads again. */
const GATHER_MS = 300;

/**
 * Read again when the server says something changed: those `wants` picks, or anything after a
 * connection that starts again. Several at once read once.
 */
export function useWorkNews(wants: (event: WorkEvent) => boolean, run: () => void): void {
  const latest = useRef({ wants, run });
  latest.current = { wants, run };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onChatEvent((event) => {
      const heard =
        event.type === "work"
          ? latest.current.wants(event)
          : event.type === "hello" || event.type === "resync";
      if (!heard) return;
      clearTimeout(timer);
      timer = setTimeout(() => latest.current.run(), GATHER_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, []);
}

/** Commas between labels, as they are written and read. */
export const labelsOf = (text: string): string[] =>
  text
    .split(",")
    .map((label) => label.trim())
    .filter(Boolean);
