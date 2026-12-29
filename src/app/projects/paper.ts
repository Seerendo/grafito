import { t } from "@/app/i18n";
import { rowsOf } from "@/components/projects/gantt/rows";
import { paperWords } from "@/components/projects/gantt/words";
import { withoutDone } from "@/domain/projects/gantt-paper";
import { paperSchema, type Paper, type PaperBlock } from "@/domain/projects/query";
import { uuid } from "@/lib/uuid";
import { baselineDrawn } from "@/server/baselines.functions";
import { planRead } from "@/server/planning.functions";
import { projectProgress } from "@/server/progress.functions";
import type { ReadProject } from "@/server/projects/projects";
import type { WorkOptions } from "@/server/projects/query";
import { workLeave } from "@/server/work-views.functions";
import { METHOD_NAME, showDay } from "./look";
import { paperPdf, type Drawn, type OnPaper, type Piece } from "./paper-pdf";
import { countedOf } from "./progress-said";
import { asking, leftOut, makeReport, PRESETS } from "./report";
import { failed, localDay } from "./work";

/** The design of a report on paper: what may go in it, and what each part says today. */

export type BlockKind = PaperBlock["kind"];
export const BLOCK_NAME: Record<BlockKind, string> = {
  cover: "Portada",
  text: "Texto",
  facts: "Datos del proyecto",
  progress: "Avance",
  gantt: "Gantt",
  table: "Tabla",
};
export const nameOfBlock = (block: PaperBlock) => block.title || t(BLOCK_NAME[block.kind]);

const LIST = PRESETS.find((one) => one.id === "list")!;
const PEOPLE = PRESETS.find((one) => one.id === "people")!;
const newId = () => uuid().slice(0, 8);

/** What can be added, each with what it begins with. */
export const ADDS: { id: string; name: string; make: () => object }[] = [
  { id: "gantt", name: "Gantt", make: () => ({ kind: "gantt", turn: "landscape" }) },
  {
    id: "packages",
    name: "Paquetes de trabajo",
    make: () => ({ kind: "table", title: t("Paquetes de trabajo"), ...LIST.asks }),
  },
  { id: "progress", name: "Avance", make: () => ({ kind: "progress" }) },
  {
    id: "figures",
    name: "Tabla de cifras",
    make: () => ({ kind: "table", title: t(PEOPLE.name), ...PEOPLE.asks }),
  },
  { id: "facts", name: "Datos del proyecto", make: () => ({ kind: "facts" }) },
  { id: "text", name: "Texto", make: () => ({ kind: "text" }) },
  { id: "cover", name: "Portada", make: () => ({ kind: "cover" }) },
];
const START: Record<string, { name: string; landscape?: boolean; parts: string[] }> = {
  status: {
    name: "Informe de avance",
    parts: ["cover", "facts", "progress", "gantt", "packages"],
  },
  gantt: { name: "Solo el Gantt", landscape: true, parts: ["gantt"] },
  packages: { name: "Solo los paquetes de trabajo", landscape: true, parts: ["packages"] },
};
export const STARTS = Object.entries(START).map(([id, { name }]) => ({ id, name }));

export const newBlock = (add: string): PaperBlock =>
  paperSchema.parse({ blocks: [{ id: newId(), ...ADDS.find((one) => one.id === add)!.make() }] })
    .blocks[0]!;
export function startOf(id: string): Paper {
  const { parts, landscape = false } = START[id] ?? START.status!;
  return paperSchema.parse({ landscape, blocks: parts.map(newBlock) });
}

export type LeftPaper = { paper: Paper; templateId: string };
/** The design each project was left with, while Grafito is open. */
export const leftPaper = new Map<string, LeftPaper>();
/** Opens with only that: what somebody asked for from another place. */
export const leavePaper = (projectId: string, start: string) =>
  void leftPaper.set(projectId, { paper: startOf(start), templateId: start });

// ── What each part says ──────────────────────────────────────────────────────

type Place = { project: ReadProject; options: WorkOptions; by: string };
const nothing = (text: string): Drawn => ({ kind: "nothing", text });
const kept = () => nothing(t("No sale por la clasificación del proyecto."));

const mayGo = async (projectId: string, draft: boolean) => {
  const answer = await workLeave({ data: { ids: [], projectId, draft } });
  if (!answer.ok) throw new Error(answer.error);
  return answer.project;
};

function factsOf(project: ReadProject): Drawn {
  const days = [project.startDate, project.endDate].map(showDay);
  const pairs: [string, string | null | undefined][] = [
    [t("Código"), project.code],
    [t("Estado"), t(project.state.name)],
    [t("Dirige"), project.leadName],
    [t("Organización"), project.orgName],
    [t("Dentro de"), project.parent?.name],
    [t("Comienzo"), days[0]],
    [t("Fin"), days[1]],
    [t("Descripción"), project.description],
    [t("Objetivos"), project.goals],
    [t("Alcance"), project.scope],
  ];
  return {
    kind: "facts",
    pairs: pairs.filter((pair): pair is [string, string] => Boolean(pair[1]?.trim())),
  };
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

async function progressOf(
  block: Extract<PaperBlock, { kind: "progress" }>,
  { project, options }: Place,
  draft: boolean,
): Promise<Drawn> {
  const [answer, states] = await Promise.all([
    projectProgress({ data: { id: project.id } }),
    block.states
      ? makeReport(
          asking({ projects: [project.id] }, { rows: ["statusId"] }),
          options,
          "",
          true,
          draft,
        )
      : null,
  ]);
  if (!answer.ok) throw new Error(answer.error);
  if (states && "error" in states) throw new Error(states.error);
  const { progress } = answer;
  return {
    kind: "progress",
    percent: progress.percent,
    figure: progress.percent === null ? t("No disponible") : `${progress.percent} %`,
    lines: [
      `${capital(t(METHOD_NAME[progress.method]))} · ${countedOf(progress)}`,
      ...(progress.hidden
        ? [t("Falta algo: hay trabajo dentro que no puedes ver, y aquí no cuenta.")]
        : []),
      ...(states?.grid.about.slice(1) ?? []),
    ],
    states: (states?.grid.rows ?? [])
      .filter((row) => row.kind === "data")
      .map((row) => ({ name: row.cells[0]!.text, count: Number(row.cells[1]!.raw ?? 0) })),
  };
}

/** More rows than these do not go to paper: nobody reads a hundred sheets of bars. */
const MOST_BARS = 2000;

async function ganttOf(
  block: Extract<PaperBlock, { kind: "gantt" }>,
  { project }: Place,
  draft: boolean,
): Promise<Drawn> {
  const [answer, base] = await Promise.all([
    planRead({ data: { projectId: project.id } }),
    block.baseline ? baselineDrawn({ data: { projectId: project.id, id: block.baseline } }) : null,
  ]);
  if (!answer.ok) throw new Error(answer.error);
  const { plan } = answer;
  // A baseline taken away since then: the Gantt is still there.
  const drawn = base?.ok ? new Map(base.dates.map((one) => [one.id, one])) : null;
  const all = rowsOf(plan, null, drawn);
  const leave = await workLeave({ data: { ids: all.map((row) => row.id), draft } });
  if (!leave.ok) throw new Error(leave.error);
  const may = new Set(leave.ids);
  const out = all.filter((row) => may.has(row.id));
  const left = all.length - out.length;
  const some = block.done ? out : withoutDone(out);
  if (!some.length) return nothing(t("Todavía no hay paquetes de trabajo."));
  return {
    kind: "gantt",
    lines: [
      ...leftOut(left),
      ...(some.length > MOST_BARS
        ? [t("Se imprimen las primeras {0} filas de {1}.", { 0: MOST_BARS, 1: some.length })]
        : []),
    ],
    gantt: {
      rows: some.slice(0, MOST_BARS),
      links: block.links ? plan.links : [],
      today: plan.today,
      time: block.time,
      facts: block.facts,
      words: paperWords(),
    },
  };
}

async function bodyOf(block: PaperBlock, place: Place, draft: boolean): Promise<Drawn> {
  const { project, options, by } = place;
  if (block.kind === "text") return { kind: "text", text: block.text };
  if (block.kind === "cover") {
    const about = `${project.code} · ${project.name}`;
    const day = showDay(localDay());
    const when = by ? t("{0}, por {1}", { 0: day, 1: by }) : day;
    return { kind: "cover", lines: [about, when] };
  }
  if (block.kind === "gantt") return ganttOf(block, place, draft);
  if (block.kind === "table") {
    const done = await makeReport(
      { query: { ...block.query, projects: [project.id] }, report: block.report },
      options,
      nameOfBlock(block),
      true,
      draft,
    );
    return "error" in done ? nothing(t(done.error)) : { kind: "table", grid: done.grid };
  }
  if (!(await mayGo(project.id, draft))) return kept();
  return block.kind === "facts" ? factsOf(project) : progressOf(block, place, draft);
}

/** What was read for the preview, while nothing of the project changes: moving a part reads nothing. */
export type Read = Map<string, Promise<Drawn>>;

const landscapeOf = (paper: Paper, block: PaperBlock) =>
  block.turn === "same" ? paper.landscape : block.turn === "landscape";

/**
 * The report whole, or only one of its parts. With `read` it is only being looked at: it is the
 * same that would go out, and nothing is written down as gone.
 */
export async function makePaper(
  paper: Paper,
  title: string,
  place: Place,
  { read, only }: { read?: Read; only?: string } = {},
): Promise<OnPaper> {
  const blocks = only ? paper.blocks.filter((one) => one.id === only) : paper.blocks;
  const pieces = await Promise.all(
    blocks.map(async (block): Promise<Piece> => {
      const { id, title: _title, fresh, turn: _turn, ...asked } = block;
      // The name of a table is in what is made of it, but it is not drawn from there.
      const key = JSON.stringify(asked);
      let found = read?.get(key);
      if (!found) {
        found = bodyOf(block, place, read !== undefined);
        read?.set(key, found);
        found.catch(() => read?.delete(key));
      }
      const body = await found.catch((failure: unknown) => {
        if (!read) throw failure;
        return nothing(t(failed(null).error));
      });
      return { id, title: nameOfBlockOn(block), fresh, landscape: landscapeOf(paper, block), body };
    }),
  );
  return paperPdf(title, paper.size, pieces);
}

/** Over it on paper: a text has a heading only if somebody wrote it. */
const nameOfBlockOn = (block: PaperBlock) =>
  block.kind === "text" || block.kind === "cover" ? block.title : nameOfBlock(block);
