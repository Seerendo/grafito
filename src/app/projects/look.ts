import type { Method } from "@/server/projects/progress";
import { intl } from "@/app/i18n";
import type { ListedProject, ProjectKind } from "@/server/projects/projects";

/** How the projects are named and shown, for all their screens. */

export const KINDS: Record<ProjectKind, string> = {
  project: "Proyecto",
  program: "Programa",
  portfolio: "Portafolio",
};

/** The name of each method, as it goes after the figure. */
export const METHOD_NAME: Record<Method, string> = {
  packages: "por paquetes",
  weighted: "ponderado",
  effort: "por esfuerzo",
  deliverables: "por entregables",
  manual: "escrito a mano",
};

/** What each one does, in one line, for whoever chooses it. */
export const METHOD_HINT: Record<Method, string> = {
  packages: "Terminados entre todos. No necesita datos: es el de siempre.",
  weighted: "El avance de cada paquete por su peso, acordado de antemano.",
  effort: "Lo hecho del esfuerzo estimado. Deja fuera lo que no tiene estimación, y lo dice.",
  deliverables: "Entregables terminados y aprobados entre todos los entregables.",
  manual: "La cifra que escribe quien dirige el proyecto, con su nombre y la fecha.",
};

/** What each level of a role allows. */
export const LEVELS: Record<number, string> = { 1: "Solo ver", 2: "Trabajar", 3: "Dirigir" };

/** The dot of each colour of the lists; whole class names, so that Tailwind finds them. */
export const DOT: Record<string, string> = {
  slate: "bg-slate-400",
  blue: "bg-blue-500",
  green: "bg-green-500",
  amber: "bg-amber-500",
  red: "bg-red-500",
  violet: "bg-violet-500",
};

/** The same colors for words: nearer to that of the text, to be read on any background. */
export const INK: Record<string, string> = {
  slate: "text-muted",
  blue: "text-[color-mix(in_oklab,var(--color-blue-500)_65%,var(--color-fg))]",
  green: "text-[color-mix(in_oklab,var(--color-green-500)_65%,var(--color-fg))]",
  amber: "text-[color-mix(in_oklab,var(--color-amber-500)_65%,var(--color-fg))]",
  red: "text-[color-mix(in_oklab,var(--color-red-500)_65%,var(--color-fg))]",
  violet: "text-[color-mix(in_oklab,var(--color-violet-500)_65%,var(--color-fg))]",
};

/** A day without an hour, written as the person's language does: never moved by a time zone. */
export const showDay = (day: string | null) =>
  day
    ? new Date(`${day}T00:00:00Z`).toLocaleDateString(intl(), {
        dateStyle: "medium",
        timeZone: "UTC",
      })
    : "";

export const showTime = (at: number) =>
  new Date(at).toLocaleString(intl(), { dateStyle: "medium", timeStyle: "short" });

/** Each project followed by those inside it; one whose parent is not in the list goes at the top. */
export function asTree(projects: readonly ListedProject[]) {
  const here = new Set(projects.map((project) => project.id));
  const inside = new Map<string | null, ListedProject[]>();
  for (const project of projects) {
    const parent = project.parentId && here.has(project.parentId) ? project.parentId : null;
    const list = inside.get(parent);
    if (list) list.push(project);
    else inside.set(parent, [project]);
  }
  const rows: { project: ListedProject; depth: number }[] = [];
  const add = (parent: string | null, depth: number) => {
    for (const project of inside.get(parent) ?? []) {
      rows.push({ project, depth });
      add(project.id, depth + 1);
    }
  };
  add(null, 0);
  return rows;
}

export const PRIMARY =
  "flex h-11 items-center justify-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50";
export const PLAIN =
  "flex h-11 items-center justify-center gap-2 rounded-md border border-line px-4 text-sm text-fg hover:bg-elevated disabled:opacity-50";
export const FIELD =
  "h-11 w-full min-w-0 rounded-md border border-line bg-inset px-3 text-sm text-fg";
export const AREA =
  "min-h-24 w-full min-w-0 resize-y rounded-md border border-line bg-inset p-3 text-sm text-fg";
