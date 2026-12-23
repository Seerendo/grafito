import type { jsPDF } from "jspdf";
import { useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { intl, t } from "@/app/i18n";
import { printPdfBytes, run } from "@/app/print";
import { Modal } from "@/components/ui/Modal";
import type { Widget } from "@/domain/vault/pivot";
import type { TableField, TableRow } from "@/domain/vault/table";
import { WidgetCard, type Reader } from "./TableDashboard";
import { titleOf } from "./widget-format";

/**
 * A table on paper: the charts and the columns that are chosen, with the rows its search and
 * filters leave. It is made in the browser, page by page, without asking the server for anything.
 */

/** Points of the page (A4), and pixels a full card is drawn at. */
const MARGIN = 32;
const SHEET = 760;
const GAP = 12;
/** Rows between two breaths, so the page answers while it is made. */
const BREATH = 200;

/** Paper is light whatever the theme. */
const PAPER = {
  colorScheme: "light",
  "--color-bg": "#ffffff",
  "--color-surface": "#ffffff",
  "--color-elevated": "#f3f3f1",
  "--color-inset": "#f7f7f5",
  "--color-fg": "#1c1b19",
  "--color-muted": "#55524c",
  "--color-faint": "#75716a",
  "--color-line": "#d9d6d0",
  // The first of each pair of styles.css.
  "--chart-1": "#257de0",
  "--chart-2": "#f47230",
  "--chart-3": "#00b894",
  "--chart-4": "#f2a600",
  "--chart-5": "#ee7fac",
  "--chart-6": "#008a17",
  "--chart-7": "#6a4ce2",
  "--chart-8": "#ec4647",
  color: "#1c1b19",
  background: "#ffffff",
} as React.CSSProperties;

const breathe = () => new Promise((resolve) => setTimeout(resolve));

export function TablePdf({
  title,
  fields,
  rows,
  total,
  widgets,
  read,
  textOf,
  onClose,
}: {
  title: string;
  fields: TableField[];
  rows: TableRow[];
  /** Rows of the table, those out of the filter included. */
  total: number;
  widgets: Widget[];
  read: Reader;
  textOf: (row: TableRow, field: TableField) => string;
  onClose: () => void;
}) {
  const [charts, setCharts] = useState(() => new Set(widgets.map((widget) => widget.id)));
  const [columns, setColumns] = useState(
    () => new Set(widgets.length ? [] : fields.map((field) => field.id)),
  );
  const [wide, setWide] = useState(false);
  const [doing, setDoing] = useState("");
  const [error, setError] = useState("");
  const [drawing, setDrawing] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const close = () => {
    alive.current = false;
    onClose();
  };

  const make = async (print = false) => {
    setError("");
    setDoing(t("Preparando PDF…"));
    flushSync(() => setDrawing(true));
    try {
      const { jsPDF } = await import("jspdf");
      const pdf = new jsPDF({ unit: "pt", format: "a4", orientation: wide ? "l" : "p" });
      const page = {
        width: pdf.internal.pageSize.getWidth(),
        height: pdf.internal.pageSize.getHeight(),
      };
      const count =
        rows.length === total
          ? t("{n} filas", { n: total })
          : t("{n} de {m} filas", { n: rows.length, m: total });
      const date = new Date().toLocaleDateString(intl(), { dateStyle: "long" });
      write(pdf, title, MARGIN, MARGIN + 12, page.width - MARGIN * 2, 16, true);
      write(pdf, `${date} · ${count}`, MARGIN, MARGIN + 28, page.width - MARGIN * 2, 9);
      let y = MARGIN + 44;
      if (charts.size) y = await drawCards(pdf, sheet.current!, page, y);
      const chosen = fields.filter((field) => columns.has(field.id));
      if (chosen.length)
        await drawRows(pdf, page, y, chosen, rows, textOf, (done) => {
          setDoing(t("Escribiendo filas… {0} de {1}", { 0: done, 1: rows.length }));
          return alive.current;
        });
      if (!alive.current) return;
      const pages = pdf.getNumberOfPages();
      for (let index = 1; index <= pages; index += 1) {
        pdf.setPage(index);
        write(pdf, `${index} / ${pages}`, page.width - MARGIN - 40, page.height - 14, 60, 8);
      }
      if (print) {
        const data = pdf.output("arraybuffer");
        close();
        await run(() => printPdfBytes(data, title));
        return;
      }
      pdf.save(`${title.replace(/[\\/:*?"<>|]+/g, " ").trim() || t("Tabla")}.pdf`);
      close();
    } catch (failure) {
      console.warn("[table] the PDF could not be made", failure);
      setError(t("No se pudo crear el PDF."));
    } finally {
      setDoing("");
      setDrawing(false);
    }
  };

  const group = (
    name: string,
    items: { id: string; label: string }[],
    chosen: Set<string>,
    choose: (next: Set<string>) => void,
  ) => (
    <fieldset disabled={Boolean(doing)} className="min-w-0 rounded-md border border-line p-3">
      <legend className="px-1 text-sm font-medium">{name}</legend>
      <button
        type="button"
        onClick={() =>
          choose(chosen.size === items.length ? new Set() : new Set(items.map((item) => item.id)))
        }
        className="mb-1 h-8 text-xs text-accent hover:underline"
      >
        {chosen.size === items.length ? t("Quitar todos") : t("Elegir todos")}
      </button>
      <div className="grid max-h-48 gap-x-3 overflow-y-auto sm:grid-cols-2">
        {items.map((item) => (
          <label key={item.id} className="flex min-h-8 min-w-0 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={chosen.has(item.id)}
              onChange={() => {
                const next = new Set(chosen);
                if (!next.delete(item.id)) next.add(item.id);
                choose(next);
              }}
              className="size-4 shrink-0 accent-[var(--color-accent)]"
            />
            <span className="truncate" title={item.label}>
              {item.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );

  return (
    <Modal title={t("Imprimir o exportar PDF")} onClose={close}>
      <form
        data-ui="table-pdf"
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void make();
        }}
      >
        {widgets.length
          ? group(
              t("Gráficos del panel"),
              widgets.map((widget) => ({ id: widget.id, label: titleOf(widget, fields) })),
              charts,
              setCharts,
            )
          : null}
        {group(
          t("Columnas de la tabla"),
          fields.map((field) => ({ id: field.id, label: field.name })),
          columns,
          setColumns,
        )}
        <label className="flex items-center gap-2 text-sm">
          {t("Hoja")}
          <select
            value={wide ? "wide" : "tall"}
            disabled={Boolean(doing)}
            onChange={(event) => setWide(event.target.value === "wide")}
            className="h-10 rounded-md border border-line bg-inset px-2"
          >
            <option value="tall">{t("Vertical")}</option>
            <option value="wide">{t("Horizontal")}</option>
          </select>
        </label>
        {rows.length < total ? (
          <p className="text-xs text-faint">
            {t("Solo cuenta las filas que dejan la búsqueda y los filtros.")}
          </p>
        ) : null}
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <div className="flex items-center justify-end gap-3">
          <span role="status" className="text-sm text-muted">
            {doing}
          </span>
          <button
            type="button"
            disabled={Boolean(doing) || (!charts.size && !columns.size)}
            onClick={() => void make(true)}
            className="h-11 rounded-md border border-line px-4 text-sm font-medium hover:bg-elevated disabled:opacity-50"
          >
            {t("Imprimir")}
          </button>
          <button
            type="submit"
            disabled={Boolean(doing) || (!charts.size && !columns.size)}
            className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
          >
            {t("Exportar")}
          </button>
        </div>
      </form>
      {drawing
        ? createPortal(
            <div
              ref={sheet}
              aria-hidden
              inert
              className="fixed top-0 left-[-10000px]"
              style={{ ...PAPER, width: SHEET }}
            >
              {widgets
                .filter((widget) => charts.has(widget.id))
                .map((widget) => (
                  <div
                    key={widget.id}
                    data-card={(widget.wide ?? 0) > 1 || isWide(widget) ? "wide" : "half"}
                    style={{
                      width: (widget.wide ?? 0) > 1 || isWide(widget) ? SHEET : (SHEET - GAP) / 2,
                    }}
                  >
                    <WidgetCard widget={widget} fields={fields} rows={rows} read={read} whole />
                  </div>
                ))}
            </div>,
            document.body,
          )
        : null}
    </Modal>
  );
}

/** What does not fit in half a sheet. */
const isWide = (widget: Widget) =>
  widget.wide === null &&
  (["columns", "full", "waterfall"].includes(widget.kind) || Boolean(widget.columnFieldId));

type Page = { width: number; height: number };

/** The cards as pictures, two in a row when they are halves; one taller than a page is cut. */
async function drawCards(pdf: jsPDF, sheet: HTMLElement, page: Page, top: number) {
  const html2canvas = (await import("html2canvas-pro")).default;
  // What draws itself to the room it has has already measured it by the next frame.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await document.fonts?.ready;
  const usable = page.width - MARGIN * 2;
  const scale = usable / SHEET;
  const bottom = page.height - MARGIN;
  let y = top;
  /** The half already in this row, waiting for the other. */
  let beside = 0;
  for (const card of sheet.querySelectorAll<HTMLElement>("[data-card]")) {
    for (const svg of card.querySelectorAll("svg")) freeze(svg);
    const canvas = await html2canvas(card, {
      backgroundColor: "#ffffff",
      scale: 2,
      logging: false,
      windowWidth: SHEET,
    });
    await breathe();
    const width = card.offsetWidth * scale;
    const height = card.offsetHeight * scale;
    const half = card.dataset.card === "half";
    if (beside && !half) {
      y += beside + GAP;
      beside = 0;
    }
    if (y + height > bottom && y > MARGIN) {
      // The one beside it stays on its page.
      pdf.addPage();
      y = MARGIN;
      beside = 0;
    }
    if (height <= bottom - y) {
      const x = beside ? MARGIN + usable - width : MARGIN;
      pdf.addImage(canvas, "PNG", x, y, width, height, undefined, "FAST");
      if (half && !beside) beside = height;
      else {
        y += Math.max(beside, height) + GAP;
        beside = 0;
      }
      continue;
    }
    const slice = Math.floor(((bottom - MARGIN) / height) * canvas.height);
    for (let from = 0; from < canvas.height; from += slice) {
      const part = document.createElement("canvas");
      part.width = canvas.width;
      part.height = Math.min(slice, canvas.height - from);
      part.getContext("2d")!.drawImage(canvas, 0, -from);
      if (from) pdf.addPage();
      const tall = (part.height / canvas.height) * height;
      pdf.addImage(part, "PNG", MARGIN, MARGIN, width, tall, undefined, "FAST");
      y = MARGIN + tall + GAP;
    }
    beside = 0;
  }
  return beside ? y + beside + GAP : y;
}

/** A drawing is copied by itself, away from the theme: its colors have to be written in it. */
function freeze(svg: SVGSVGElement) {
  for (const node of [svg, ...svg.querySelectorAll<SVGElement>("*")]) {
    const style = getComputedStyle(node);
    for (const name of ["fill", "stroke", "opacity"] as const)
      node.style.setProperty(name, style.getPropertyValue(name));
    if (node.tagName === "text")
      for (const name of ["font-size", "font-weight", "font-family"])
        node.style.setProperty(name, style.getPropertyValue(name));
  }
}

const LETTERS = /^[\x20-\x7e\u00a0-\u00ff]*$/;

/** One line of text, cut to its room. Alphabets the fonts of a PDF do not have go as a picture. */
function write(
  pdf: jsPDF,
  text: string,
  x: number,
  y: number,
  room: number,
  size: number,
  bold = false,
) {
  const plain = text
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ");
  if (LETTERS.test(plain)) {
    pdf.setFont("helvetica", bold ? "bold" : "normal");
    pdf.setFontSize(size);
    pdf.setTextColor(28, 27, 25);
    let shown = plain;
    if (pdf.getTextWidth(shown) > room) {
      // Close at once, whatever its length, and then letter by letter.
      shown = shown.slice(0, Math.ceil((shown.length * room) / pdf.getTextWidth(shown)) + 2);
      while (shown && pdf.getTextWidth(`${shown}...`) > room) shown = shown.slice(0, -1);
      shown += "...";
    }
    pdf.text(shown, x, y);
    return;
  }
  const canvas = document.createElement("canvas");
  const zoom = 3;
  canvas.width = Math.ceil(room * zoom);
  canvas.height = Math.ceil(size * 1.4 * zoom);
  const draw = canvas.getContext("2d")!;
  draw.scale(zoom, zoom);
  draw.font = `${bold ? 600 : 400} ${size}px Helvetica, Arial, sans-serif`;
  draw.fillStyle = "#1c1b19";
  let shown = text.slice(0, 400);
  while (shown && draw.measureText(shown).width > room) shown = shown.slice(0, -1);
  draw.fillText(shown, 0, size);
  pdf.addImage(canvas, "PNG", x, y - size, room, size * 1.4, undefined, "FAST");
}

const ROW = 16;

async function drawRows(
  pdf: jsPDF,
  page: Page,
  top: number,
  fields: TableField[],
  rows: TableRow[],
  textOf: (row: TableRow, field: TableField) => string,
  onStep: (done: number) => boolean,
) {
  const usable = page.width - MARGIN * 2;
  const bottom = page.height - MARGIN;
  // Each column takes its part of the page by what its first rows and its name measure.
  const sizes = fields.map((field) => {
    const longest = rows
      .slice(0, 200)
      .reduce((most, row) => Math.max(most, textOf(row, field).length), field.name.length + 1);
    return Math.max(5, Math.min(40, longest));
  });
  const sum = sizes.reduce((a, b) => a + b, 0);
  const widths = sizes.map((size) => (size / sum) * usable);
  let y = top;
  const line = (texts: string[], bold: boolean) => {
    let x = MARGIN;
    texts.forEach((text, index) => {
      const width = widths[index]!;
      if (text) write(pdf, text, x + 3, y + 11, width - 6, 8, bold);
      x += width;
    });
    pdf.setDrawColor(217, 214, 208);
    pdf.line(MARGIN, y + ROW, MARGIN + usable, y + ROW);
    y += ROW;
  };
  const head = () => {
    pdf.setFillColor(243, 243, 241);
    pdf.rect(MARGIN, y, usable, ROW, "F");
    line(
      fields.map((field) => field.name),
      true,
    );
  };
  if (y + ROW * 3 > bottom) {
    pdf.addPage();
    y = MARGIN;
  }
  head();
  for (const [index, row] of rows.entries()) {
    if (y + ROW > bottom) {
      pdf.addPage();
      y = MARGIN;
      head();
    }
    line(
      fields.map((field) => textOf(row, field)),
      false,
    );
    if (index % BREATH === BREATH - 1) {
      if (!onStep(index + 1)) return;
      await breathe();
    }
  }
}
