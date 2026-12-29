import { ChevronDown, Printer } from "lucide-react";
import { useEffect, useRef } from "react";
import { intl, t } from "@/app/i18n";
import { printSheets, run } from "@/app/print";
import { savePdf } from "@/app/projects/save-pdf";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { ganttSvg, svgSize, SVG_ROW, type SvgInput } from "@/domain/projects/gantt-svg";
import { treeRows, type GanttZoom } from "@/domain/projects/gantt";
import { toCsv } from "@/domain/vault/table";
import { useCurrentUser } from "@/lib/auth/use-current-user";
import { workLeave } from "@/server/work-views.functions";
import { dateText } from "./text";
import type { GanttLink, GanttRow } from "./types";
import { ganttWords, paperWords } from "./words";

/** More rows than these do not go to paper: nobody reads a hundred sheets of bars. */
export const PRINT_MOST = 2000;
/** What fits of a landscape A4 inside its margins, in pixels of the screen. */
const SHEET = { width: 1047, height: 700 };
/** Narrower than this on paper, the letters cannot be read. */
const SMALLEST = 0.35;

type Props = {
  rows: readonly GanttRow[];
  links: readonly GanttLink[];
  today: string;
  zoom: GanttZoom;
  /** Of the sheet and of the files. */
  title: string;
  /** Rows that are no package: the groups of a timeline. */
  isGroup?: (id: string) => boolean;
  /** To the design of a report with it, where there is one. */
  onDesign?: () => void;
};

/** Print the Gantt, or take it as a drawing or as a table. */
export function GanttExport({ rows, links, today, zoom, title, isGroup, onDesign }: Props) {
  const menu = useContextMenu();
  const button = useRef<HTMLButtonElement>(null);
  const user = useCurrentUser();
  const open = menu.element !== null;
  const wasOpen = useRef(false);

  // A menu closed with Escape leaves the focus where it came from.
  useEffect(() => {
    if (wasOpen.current && !open) {
      const at = document.activeElement;
      if (!at || at === document.body) button.current?.focus();
    }
    wasOpen.current = open;
  }, [open]);

  const input = (some: readonly GanttRow[]): SvgInput => ({
    rows: some,
    links,
    today,
    zoom,
    title,
    words: {
      ...ganttWords(),
      note: user?.displayName
        ? t("Impreso el {0} por {1}", { 0: dateText(today), 1: user.displayName })
        : t("Impreso el {0}", { 0: dateText(today) }),
    },
  });

  /** What may leave, as its classification says: the server knows, and writes it down. */
  const leave = async (then: (some: readonly GanttRow[]) => void) => {
    const packages = rows.filter((row) => !isGroup?.(row.id));
    const answer = await workLeave({ data: { ids: packages.map((row) => row.id) } }).catch(
      () => null,
    );
    if (!answer?.ok) return toast(t(failed(answer).error), "danger");
    const may = new Set(answer.ids);
    const left = packages.length - may.size;
    if (left)
      toast(
        left === 1
          ? t("1 no sale por su clasificación.")
          : t("{0} no salen por su clasificación.", { 0: left.toLocaleString(intl()) }),
      );
    then(left ? rows.filter((row) => isGroup?.(row.id) || may.has(row.id)) : rows);
  };

  /** Those that go to paper, in their order. */
  const first = (rows: readonly GanttRow[]) => {
    const list = treeRows(rows, new Set());
    if (list.length > PRINT_MOST)
      toast(
        t("Se imprimen las primeras {0} filas de {1}.", {
          0: PRINT_MOST.toLocaleString(intl()),
          1: list.length.toLocaleString(intl()),
        }),
      );
    return list.length > PRINT_MOST ? list.slice(0, PRINT_MOST).map((item) => item.row) : rows;
  };

  const pdf = async (rows: readonly GanttRow[]) => {
    try {
      const { paperPdf } = await import("@/app/projects/paper-pdf");
      const heading = `${t("Gantt")} · ${title}`;
      const lines = [input([]).words.note ?? ""];
      const { blob } = await paperPdf(heading, "a4", [
        {
          id: "gantt",
          title: heading,
          fresh: false,
          landscape: true,
          body: {
            kind: "gantt",
            lines,
            gantt: {
              rows: first(rows),
              links,
              today,
              time: "fit",
              facts: ["start", "finish", "progress"],
              words: paperWords(),
            },
          },
        },
      ]);
      savePdf(blob, heading);
    } catch {
      toast(t("No se pudo completar."), "danger");
    }
  };

  const print = (rows: readonly GanttRow[]) => {
    const some = first(rows);
    const drawing = input(some);
    const size = svgSize(drawing);
    const scale = Math.min(1, SHEET.width / size.width);
    if (scale < SMALLEST)
      toast(t("Es muy ancho para el papel: con una escala de tiempo más lejana se lee mejor."));
    const each = Math.max(5, Math.floor((SHEET.height / scale - size.head - 4) / SVG_ROW));
    const sheets: string[] = [];
    for (let first = 0; first < Math.max(1, size.rows); first += each)
      sheets.push(ganttSvg(drawing, { first, last: first + each, id: `s${sheets.length}` }));
    void run(() => printSheets(sheets, title));
  };

  const download = (text: string, type: string, extension: string) => {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${title}.${extension}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const csv = (rows: readonly GanttRow[]) => {
    const kinds = { task: t("Tarea"), summary: t("Resumen"), milestone: t("Hito") };
    const byId = new Map(rows.map((row) => [row.id, row]));
    const table = [
      [
        t("Código"),
        t("Título"),
        t("Clase"),
        t("Dentro de"),
        t("Comienzo"),
        t("Fin"),
        t("Duración"),
        t("Avance"),
        t("Holgura"),
        t("Crítico"),
        t("Fecha límite"),
        t("Comienzo de la línea base"),
        t("Fin de la línea base"),
      ],
      // Days as every program reads them; numbers without units.
      ...treeRows(rows, new Set()).map(({ row }) => [
        row.code,
        row.title,
        kinds[row.kind],
        row.parentId ? (byId.get(row.parentId)?.code ?? "") : "",
        row.start ?? "",
        row.finish ?? "",
        row.days === null ? "" : String(row.days),
        row.progress === null ? "" : String(row.progress),
        row.float === null ? "" : String(row.float),
        row.critical ? t("Sí") : "",
        row.deadline ?? "",
        row.baseline?.start ?? "",
        row.baseline?.finish ?? "",
      ]),
    ];
    download(toCsv(table), "text/csv;charset=utf-8", "csv");
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={t("Imprimir y exportar")}
        title={t("Imprimir y exportar")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (open) return menu.close();
          const at = button.current!.getBoundingClientRect();
          menu.openAt(at.left, at.bottom + 4, [
            { label: t("Descargar PDF"), onClick: () => void leave((some) => void pdf(some)) },
            ...(onDesign ? [{ label: t("Diseñar un informe…"), onClick: onDesign }] : []),
            { label: t("Imprimir"), onClick: () => void leave(print) },
            {
              label: t("Descargar SVG"),
              onClick: () =>
                void leave((some) =>
                  download(ganttSvg(input(some)), "image/svg+xml;charset=utf-8", "svg"),
                ),
            },
            { label: t("Descargar CSV"), onClick: () => void leave(csv) },
          ]);
          // The first item takes the focus, as in any menu.
          requestAnimationFrame(() =>
            document.querySelector<HTMLElement>('[data-ui="popover"] [role="menuitem"]')?.focus(),
          );
        }}
        className="flex h-11 shrink-0 items-center gap-1.5 rounded-md px-3 text-sm text-muted hover:bg-elevated hover:text-fg"
      >
        <Printer aria-hidden="true" className="size-4" />
        <span className="hidden @xl:inline">{t("Imprimir y exportar")}</span>
        <ChevronDown aria-hidden="true" className="size-3.5" />
      </button>
      {menu.element}
    </>
  );
}
