import type { jsPDF } from "jspdf";
import { dayNumber } from "@/domain/calendar/time";
import {
  arrow,
  boxOf,
  diamondOf,
  ticks,
  treeRows,
  xOf,
  type Box,
  type GanttZoom,
} from "@/domain/projects/gantt";
import { paperTime, pathSteps } from "@/domain/projects/gantt-paper";
import type { SvgLink, SvgRow, SvgWords } from "@/domain/projects/gantt-svg";
import type { Paper } from "@/domain/projects/query";
import { cutTo, type Sheets } from "./paper-pdf";

/**
 * A Gantt on paper: its tree and its bars, with the names and the dates of time on every sheet.
 * Across one sheet, or at a scale and on those it takes: first down, then to the right.
 */

export type GanttFact = Extract<Paper["blocks"][number], { kind: "gantt" }>["facts"][number];
export type GanttOnPaper = {
  rows: readonly (SvgRow & { days: number | null })[];
  links: readonly SvgLink[];
  today: string;
  time: GanttZoom | "fit";
  facts: readonly GanttFact[];
  words: Omit<SvgWords, "note"> & { facts: Record<GanttFact, string>; fitted: string };
};

/** Points of each unit of the drawing, which are the pixels of the screen. */
const K = 0.7;
const ROW = 22 * K;
const HEAD = 34 * K;
const LEGEND = 16;
const [CODE, FACT] = [54, 54];
const [MUTED, LINE, BLUE, PALE, RED, ROSE, GRAY] = [
  "#6b7280",
  "#e5e7eb",
  "#2563eb",
  "#dbeafe",
  "#dc2626",
  "#fee2e2",
  "#9ca3af",
];

export function drawGantt(sheets: Sheets, gantt: GanttOnPaper): void {
  const { pdf } = sheets;
  const { words, facts } = gantt;
  const list = treeRows(gantt.rows, new Set());
  // As wide as the longest title, while the bars keep most of the sheet.
  sheets.font(7.5, true);
  const longest = list.reduce(
    (most, { row, level }) =>
      Math.max(most, pdf.getTextWidth(row.title) + Math.min(level - 1, 8) * 6 + 12),
    0,
  );
  const name = Math.max(90, Math.min(longest, sheets.width * 0.32));
  const pane = CODE + name + facts.length * FACT;
  const bars = sheets.width - pane;
  const { scale, parts, fitted } = paperTime(gantt.rows, gantt.today, gantt.time, bars / K);
  if (fitted) sheets.lines(words.fitted, 8, { color: MUTED });
  const rowOf = new Map(list.map((item, at) => [item.row.id, at]));
  const factOf = (row: GanttOnPaper["rows"][number], fact: GanttFact) =>
    fact === "days"
      ? row.days === null
        ? ""
        : String(row.days)
      : fact === "progress"
        ? row.progress === null
          ? ""
          : `${Math.round(row.progress)} %`
        : row[fact]
          ? words.date(row[fact])
          : "";

  /** Side by side with others, one without any bar says nothing that those do not say. */
  const idle = (part: { from: number; to: number }, first: number, last: number) =>
    parts.length > 1 &&
    list
      .slice(first, last)
      .every(({ row }) => row.start !== null && row.finish !== null && !onDays(row, part));
  let begun = false;
  for (const part of parts) {
    for (let first = 0; first < Math.max(1, list.length);) {
      if (!begun) sheets.need(LEGEND + HEAD + ROW * 3);
      const from = begun ? sheets.start : sheets.y;
      const each = Math.max(1, Math.floor((sheets.bottom - from - LEGEND - HEAD) / ROW));
      const last = Math.min(list.length, first + each);
      if (!idle(part, first, last)) {
        if (begun) sheets.next();
        begun = true;
        legend(sheets, words);
        sheet(part, first, last, sheets.y);
        sheets.y += HEAD + (last - first) * ROW + 4;
      }
      first = Math.max(last, first + 1);
    }
  }

  function sheet(part: { from: number; to: number }, first: number, last: number, top: number) {
    const left = sheets.left + pane;
    /** Of a point of the whole drawing, on this sheet. */
    const at = (x: number) => left + (x - xOf(scale, part.from)) * K;
    const wide = Math.min(bars, (part.to - part.from + 1) * scale.day * K);
    const right = left + wide;
    const body = top + HEAD;
    const yOf = (index: number) => body + (index - first) * ROW;
    const end = yOf(last);

    // The header of time, and its lines over the rows.
    const { top: upper, low } = ticks(scale.zoom, part.from, part.to);
    pdf.setDrawColor(LINE).setLineWidth(0.4);
    for (const tick of low) {
      const x = at(xOf(scale, tick.day));
      if (x > left && x < right) pdf.line(x, body, x, end);
    }
    pdf.setDrawColor(GRAY);
    [upper, low].forEach((some, row) => {
      const y = top + (row * HEAD) / 2;
      for (const tick of some) {
        const from = Math.max(left, at(xOf(scale, tick.day)));
        const to = Math.min(right, at(xOf(scale, tick.day + tick.days)));
        if (from > left) pdf.line(from, y, from, y + HEAD / 2);
        sheets.font(6.5, row === 0, MUTED);
        const said = words.tick(tick, row === 0);
        // Too narrow to say it whole: only its line.
        if (pdf.getTextWidth(said) + 3 <= to - from) pdf.text(said, from + 2, y + HEAD / 2 - 3.5);
      }
    });
    pdf.line(sheets.left, top, right, top).line(sheets.left, body, right, body);
    pdf.line(left, top, left, end);
    sheets.font(7, true, MUTED);
    pdf.text(cutTo(pdf, words.code, CODE - 6), sheets.left + 2, body - 4);
    pdf.text(cutTo(pdf, words.title, name - 6), sheets.left + CODE, body - 4);
    facts.forEach((fact, index) =>
      pdf.text(
        cutTo(pdf, words.facts[fact], FACT - 4),
        sheets.left + CODE + name + index * FACT,
        body - 4,
      ),
    );

    pdf.setDrawColor(LINE);
    for (let index = first; index < last; index += 1) {
      const { row, level } = list[index]!;
      const y = yOf(index);
      pdf.line(sheets.left, y + ROW, right, y + ROW);
      const indent = Math.min(level - 1, 8) * 6;
      sheets.font(6.5, false, MUTED);
      pdf.text(cutTo(pdf, row.code, CODE - 4), sheets.left + 2, y + ROW - 5);
      sheets.font(7.5, row.kind === "summary");
      pdf.text(cutTo(pdf, row.title, name - 8 - indent), sheets.left + CODE + indent, y + ROW - 5);
      sheets.font(6.5);
      facts.forEach((fact, place) =>
        pdf.text(
          cutTo(pdf, factOf(row, fact), FACT - 4),
          sheets.left + CODE + name + place * FACT,
          y + ROW - 5,
        ),
      );
    }

    pdf.saveGraphicsState();
    pdf
      .rect(left, top, wide, end - top, null)
      .clip()
      .discardPath();
    for (let index = first; index < last; index += 1) bar(list[index]!.row, yOf(index), at);
    arrows(first, last, yOf, at);
    const now = at(xOf(scale, dayNumber(gantt.today)) + scale.day / 2);
    if (now >= left && now <= right) {
      pdf.setDrawColor(BLUE).setLineWidth(1).setLineDashPattern([4, 2.5], 0);
      pdf.line(now, top + HEAD / 2, now, end).setLineDashPattern([], 0);
    }
    pdf.restoreGraphicsState();
  }

  function boxOfRow(row: SvgRow): Box | null {
    if (row.start === null || row.finish === null) return null;
    return row.kind === "milestone"
      ? diamondOf(scale, row.finish)
      : boxOf(scale, { start: row.start, finish: row.finish });
  }

  function bar(row: SvgRow, y: number, at: (x: number) => number) {
    if (row.baseline) {
      const base = boxOf(scale, row.baseline);
      pdf.setFillColor(GRAY).rect(at(base.left), y + ROW - 3.6, base.width * K, 2.2, "F");
    }
    if (row.deadline) {
      const x = at(xOf(scale, dayNumber(row.deadline) + 1));
      pdf.setDrawColor(RED).setLineWidth(1);
      pdf.line(x, y + 1.5, x, y + ROW - 1.5);
      pdf.lines(
        [
          [3.5, 2],
          [-3.5, 2],
        ],
        x,
        y + 1.5,
      );
    }
    const box = boxOfRow(row);
    if (!box) return;
    const [x, wide, middle] = [at(box.left), box.width * K, y + ROW / 2];
    const tone = row.critical ? RED : BLUE;
    if (row.kind === "milestone")
      return diamond(pdf, x + wide / 2, middle, tone, row.done ? tone : "#ffffff", row.critical);
    if (row.kind === "summary") {
      pdf.setFillColor(row.critical ? RED : "#4b5563");
      pdf.rect(x, middle - 2.8, wide, 5, "F");
      const foot = Math.min(3.5, wide / 2);
      pdf.triangle(x, middle + 2, x + foot, middle + 2, x, middle + 4.6, "F");
      pdf.triangle(x + wide, middle + 2, x + wide - foot, middle + 2, x + wide, middle + 4.6, "F");
      return;
    }
    pdf
      .setFillColor(row.critical ? ROSE : PALE)
      .setDrawColor(tone)
      .setLineWidth(row.critical ? 1.5 : 0.7)
      .setLineDashPattern(row.mode === "manual" ? [2, 1.4] : [], 0)
      .rect(x, middle - 4.2, wide, 8.4, "FD")
      .setLineDashPattern([], 0);
    const done = Math.max(0, Math.min(100, row.progress ?? 0));
    if (done) pdf.setFillColor(tone).rect(x, middle - 2.1, (wide * done) / 100, 4.2, "F");
  }

  function arrows(
    first: number,
    last: number,
    yOf: (index: number) => number,
    at: (x: number) => number,
  ) {
    for (const link of gantt.links) {
      const [from, to] = [rowOf.get(link.from), rowOf.get(link.to)];
      if (from === undefined || to === undefined || from === to) continue;
      if (Math.max(from, to) < first || Math.min(from, to) >= last) continue;
      const [start, end] = [boxOfRow(list[from]!.row), boxOfRow(list[to]!.row)];
      if (!start || !end) continue;
      // In rows of the drawing, which begin with the first one of this sheet.
      const middle = (index: number) => ((yOf(index) - yOf(first)) / ROW + 0.5) * 22;
      const drawn = arrow(link.type, { ...start, y: middle(from) }, { ...end, y: middle(to) }, 22);
      const tone = link.critical ? RED : MUTED;
      pdf
        .setDrawColor(tone)
        .setFillColor(tone)
        .setLineWidth(link.critical ? 1.1 : 0.6);
      for (const [path, style] of [
        [drawn.line, "S"],
        [drawn.head, "F"],
      ] as const) {
        for (const step of pathSteps(path)) {
          if (step.to === "Z") pdf.close();
          else pdf[step.to === "M" ? "moveTo" : "lineTo"](at(step.x), yOf(first) + step.y * K);
        }
        if (style === "S") pdf.stroke();
        else pdf.fill();
      }
    }
  }
}

function diamond(
  pdf: jsPDF,
  x: number,
  y: number,
  tone: string,
  fill: string,
  critical: boolean,
): void {
  pdf
    .setDrawColor(tone)
    .setFillColor(fill)
    .setLineWidth(critical ? 1.7 : 1)
    .lines(
      [
        [4.2, 4.2],
        [-4.2, 4.2],
        [-4.2, -4.2],
      ],
      x,
      y - 4.2,
      [1, 1],
      "FD",
      true,
    );
}

/** Whether something of that row is drawn on those days. */
function onDays(row: SvgRow, { from, to }: { from: number; to: number }): boolean {
  const spans = [
    [row.start, row.finish],
    [row.baseline?.start, row.baseline?.finish],
    [row.deadline, row.deadline],
  ];
  return spans.some(
    ([start, finish]) => start && finish && dayNumber(start) <= to && dayNumber(finish) >= from,
  );
}

/** What each mark means, over the bars. */
function legend(sheets: Sheets, words: GanttOnPaper["words"]) {
  const { pdf } = sheets;
  const y = sheets.y + 7;
  let x = sheets.left;
  const said = (text: string) => {
    sheets.font(7, false, MUTED);
    pdf.text(text, x, y + 2.5);
    x += pdf.getTextWidth(text) + 12;
  };
  pdf
    .setFillColor(ROSE)
    .setDrawColor(RED)
    .setLineWidth(1.5)
    .rect(x, y - 3, 14, 6, "FD");
  x += 18;
  said(words.critical);
  pdf.setFillColor(GRAY).rect(x, y - 1, 14, 2.2, "F");
  x += 18;
  said(words.baseline);
  diamond(pdf, x + 5, y, BLUE, "#ffffff", false);
  x += 13;
  said(words.milestone);
  pdf.setDrawColor(BLUE).setLineWidth(1).setLineDashPattern([4, 2.5], 0);
  pdf.line(x, y, x + 14, y).setLineDashPattern([], 0);
  x += 18;
  said(words.today);
  sheets.y += LEGEND;
}
