import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ganttSvg,
  svgSize,
  xml,
  type SvgInput,
  type SvgRow,
} from "../../../src/domain/projects/gantt-svg.ts";

const WORDS: SvgInput["words"] = {
  code: "Código",
  title: "Título",
  start: "Comienzo",
  finish: "Fin",
  today: "Hoy",
  critical: "Crítico",
  baseline: "Línea base",
  milestone: "Hito",
  blocked: "Bloqueado",
  done: "Terminado",
  note: "Impreso el 27 dic 2026",
  tick: (tick) => `T${tick.day}`,
  date: (date) => date,
};

const row = (id: string, more: Partial<SvgRow> = {}): SvgRow => ({
  id,
  parentId: null,
  code: id.toUpperCase(),
  title: `Paquete ${id}`,
  kind: "task",
  start: "2026-06-01",
  finish: "2026-06-05",
  deadline: null,
  baseline: null,
  progress: null,
  critical: false,
  blocked: false,
  done: false,
  ...more,
});

const input = (rows: SvgRow[], more: Partial<SvgInput> = {}): SvgInput => ({
  rows,
  links: [],
  today: "2026-06-03",
  zoom: "week",
  title: "Plan",
  words: WORDS,
  ...more,
});

/** What a browser would refuse: the text is read as XML, as a file opened alone is. */
function wellFormed(svg: string): void {
  const open: string[] = [];
  for (const [, close, name, self] of svg.matchAll(/<(\/?)([a-zA-Z]+)[^>]*?(\/?)>/g)) {
    if (close) assert.equal(open.pop(), name, `</${name}> closes what was open`);
    else if (!self) open.push(name!);
  }
  assert.deepEqual(open, []);
  assert.ok(!/&(?!#\d+;|amp;|lt;|gt;|quot;|apos;)/.test(svg), "every & is an entity");
}

test("nothing written can leave its text", () => {
  assert.equal(xml(`<script>&"'`), "&#60;script&#62;&#38;&#34;&#39;");
  assert.equal(xml("a\u0000b\u0007c\u001Fd"), "abcd");
  assert.equal(xml("\uD800x"), "x", "half a character goes");
  const svg = ganttSvg(
    input(
      [
        row("a", { title: `<script>alert(1)</script> & </svg><svg onload="x">`, code: "<b>" }),
        row("b", { title: "Ü".repeat(500) }),
      ],
      { title: `Plan & <i>"Q3"</i>` },
    ),
  );
  assert.ok(!svg.includes("<script"));
  assert.ok(!svg.includes("<i>"));
  assert.ok(!svg.includes(`onload="`), "as text it is harmless; as an attribute it is not");
  assert.ok(svg.includes("&#60;script&#62;"));
  assert.ok(svg.includes("Plan &#38; &#60;i&#62;"));
  assert.ok(svg.includes("…"), "a long title is cut");
  assert.equal((svg.match(/<svg/g) ?? []).length, 1);
  wellFormed(svg);
});

test("each row is drawn in the order of its tree, its parent before it", () => {
  const svg = ganttSvg(
    input([
      row("child", { parentId: "top", title: "Hijo" }),
      row("top", { kind: "summary", title: "Padre", start: "2026-06-01", finish: "2026-06-20" }),
      row("other", { title: "Otro" }),
    ]),
  );
  const at = (text: string) => svg.indexOf(`>${text}</tspan>`);
  assert.ok(at("Padre") > 0 && at("Padre") < at("Hijo") && at("Hijo") < at("Otro"));
  assert.ok(svg.includes(`font-weight="600"><tspan`), "a parent is in bold");
  assert.equal(svgSize(input([row("a"), row("b")])).rows, 2);
});

test("milestones, critical ones, baselines, deadlines, links and today", () => {
  const svg = ganttSvg(
    input(
      [
        row("a", {
          critical: true,
          progress: 50,
          baseline: { start: "2026-05-28", finish: "2026-06-02" },
        }),
        row("m", { kind: "milestone", start: "2026-06-08", finish: "2026-06-08", done: true }),
        row("d", { deadline: "2026-06-04", blocked: true, mode: "manual" }),
      ],
      {
        links: [
          { from: "a", to: "m", type: "FS", critical: true },
          { from: "a", to: "gone", type: "FS", critical: false },
        ],
      },
    ),
  );
  assert.ok(svg.includes("-hatch)"), "a critical bar has a pattern besides its colour");
  assert.ok(svg.includes("(Crítico)"), "and says so in words");
  assert.ok(svg.includes("(Hito, Terminado)"));
  assert.ok(svg.includes("(Bloqueado)"));
  assert.ok(svg.includes(`stroke-dasharray="3 2"`), "a manual one is dashed");
  assert.ok(svg.includes(`height="3" fill="#9ca3af"`), "the baseline");
  assert.ok(/<path d="M[\d.]+ [\d.]+L[\d.]+ [\d.]+L/.test(svg), "the diamond of the milestone");
  assert.ok(/stroke="#dc2626" stroke-width="2" fill="none"\/>/.test(svg), "the critical link");
  assert.ok(svg.includes(">Hoy</text>"));
  assert.ok(svg.includes(">Impreso el 27 dic 2026</text>"));
  wellFormed(svg);
});

test("without dates a row is in the tree and has no bar; with no rows there is a sheet", () => {
  const svg = ganttSvg(input([row("a", { start: null, finish: null }), row("b")]));
  assert.ok(svg.includes(">Paquete a</tspan>"));
  assert.ok(!svg.includes(">Paquete a</text>"), "no title after a bar");
  assert.ok(svg.includes(">Paquete b</text>"));
  const empty = ganttSvg(input([]));
  assert.ok(empty.startsWith("<svg") && empty.endsWith("</svg>"));
  wellFormed(empty);
  const wrong = ganttSvg(input([row("x", { start: "2199-01-01", finish: "2199-01-02" })]));
  assert.ok(
    Number(/width="([\d.]+)"/.exec(wrong)![1]) < 500_000,
    "a date typed wrong stays drawable",
  );
});

test("a thousand rows, whole and in sheets", () => {
  const rows = Array.from({ length: 1000 }, (_, at) =>
    row(`r${at}`, {
      parentId: at % 10 === 0 ? null : `r${at - (at % 10)}`,
      kind: at % 10 === 0 ? "summary" : at % 37 === 0 ? "milestone" : "task",
      start: `2026-${String((at % 12) + 1).padStart(2, "0")}-01`,
      finish: `2026-${String((at % 12) + 1).padStart(2, "0")}-20`,
      critical: at % 7 === 0,
    }),
  );
  const links = rows.slice(1).map((one, at) => ({
    from: rows[at]!.id,
    to: one.id,
    type: "FS" as const,
    critical: at % 5 === 0,
  }));
  const started = performance.now();
  const svg = ganttSvg(input(rows, { links }));
  assert.ok(performance.now() - started < 2000, "it does not take long");
  assert.ok(svg.length < 1_500_000, `${svg.length} characters`);
  assert.equal((svg.match(/<tspan x="4" fill/g) ?? []).length, 1000);
  const size = svgSize(input(rows));
  assert.equal(size.rows, 1000);
  const sheet = ganttSvg(input(rows, { links }), { first: 30, last: 60, id: "p2" });
  assert.equal((sheet.match(/<tspan x="4" fill/g) ?? []).length, 30);
  assert.ok(sheet.includes(`id="p2-chart"`) && sheet.includes(">Código</text>"));
  assert.ok(sheet.length < svg.length / 10);
  wellFormed(sheet);
});
