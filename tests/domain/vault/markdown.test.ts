import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findSection,
  outline,
  renderMarkdown,
  sections,
  slugify,
} from "../../../src/domain/vault/markdown.ts";

test("sections: where each heading starts and what it governs, after front matter too", () => {
  const source =
    "---\nestado: ok\n---\n# Guía\nIntro\n## Instalar\nPaso\n### Docker\nUp\n## Usar\nFin\n";
  const list = sections(source);
  assert.deepEqual(
    list.map((section) => [section.slug, source.slice(section.offset, section.end)]),
    [
      ["guía", "# Guía\nIntro\n## Instalar\nPaso\n### Docker\nUp\n## Usar\nFin\n"],
      ["instalar", "## Instalar\nPaso\n### Docker\nUp\n"],
      ["docker", "### Docker\nUp\n"],
      ["usar", "## Usar\nFin\n"],
    ],
  );
  const install = findSection(source, "Instalar")!;
  assert.equal(source.slice(install.bodyOffset, install.end), "Paso\n### Docker\nUp\n");
  assert.equal(findSection(source, "#docker")?.text, "Docker");
  assert.equal(findSection(source, "usar")?.slug, "usar");
  assert.equal(findSection(source, "No existe"), null);
  // Anchors match the view's even with a heading inside a quote before.
  const quoted = "> ## Usar\n\n## Usar\ntexto";
  assert.equal(sections(quoted)[0]?.slug, "usar-1");
});

const html = (source: string, options = {}) => renderMarkdown(source, options).html;

test("emphasis with underscores and asterisks, as VS Code reads it", () => {
  const out = html("_cursiva_, __negrita__, ***las dos***, *otra* y snake_case_name");
  assert.match(out, /<em>cursiva<\/em>/);
  assert.match(out, /<strong>negrita<\/strong>/);
  assert.match(out, /<em><strong>las dos<\/strong><\/em>/);
  assert.match(out, /snake_case_name/);
  assert.doesNotMatch(out, /<em>case<\/em>/);
});

test("inline code: backticks inside, double backticks, code inside bold", () => {
  const out = html("Usa `` a`b `` y **`npm test`** antes de `git push`; `#no-tag` ni `**x**`.");
  assert.match(out, /<code>a`b<\/code>/);
  assert.match(out, /<strong><code>npm test<\/code><\/strong>/);
  assert.match(out, /<code>git push<\/code>/);
  assert.match(out, /<code>#no-tag<\/code>/);
  assert.match(out, /<code>\*\*x\*\*<\/code>/);
  assert.doesNotMatch(out, /data-tag/);
});

test("several fences in a row stay apart; Mermaid ones become placeholders", () => {
  const source = [
    "```mermaid",
    "flowchart LR",
    "  A --> B",
    "```",
    "```mermaid",
    "sequenceDiagram",
    "  A->>B: hola",
    "```",
    '```ts title="app.ts"',
    "const a = 1;",
    "```",
    "```",
    "plain",
    "```",
  ].join("\n");
  const out = renderMarkdown(source, { mermaid: true });
  assert.equal(out.mermaid.length, 2);
  assert.match(out.mermaid[0]!, /^flowchart LR/);
  assert.match(out.mermaid[1]!, /^sequenceDiagram/);
  assert.match(out.html, /data-mermaid="0"[\s\S]*data-mermaid="1"/);
  assert.match(
    out.html,
    /<figcaption>app\.ts<\/figcaption><pre><code class="language-ts">const a = 1;/,
  );
  assert.match(out.html, /<pre><code>plain<\/code><\/pre>/);
  // Without Mermaid on, the diagram is shown as its code.
  assert.equal(renderMarkdown(source).mermaid.length, 0);
});

test("image captions: above, below, and the title", () => {
  const below = html("![Plano](https://ex.test/p.png)\n: Figura 1. Plano general");
  assert.match(
    below,
    /<figure class="md-figure"><div class="md-figure-images"><img src="https:\/\/ex\.test\/p\.png" alt="Plano"[^>]*><\/div><figcaption>Figura 1\. Plano general<\/figcaption><\/figure>/,
  );
  const above = html(": **Figura 2.** Arriba\n![x](https://ex.test/x.png)");
  assert.match(
    above,
    /<figcaption class="md-caption-top"><strong>Figura 2\.<\/strong> Arriba<\/figcaption><div class="md-figure-images">/,
  );
  const titled = html('![x](https://ex.test/x.png "Pie desde el título")');
  assert.match(titled, /<figcaption>Pie desde el título<\/figcaption>/);
  // A vault file by its name, and an embed with its caption.
  assert.match(
    html("![Logo](logo%20azul.png)"),
    /<img data-vault-src="logo azul\.png" alt="Logo">/,
  );
  assert.match(html("![[foto.jpg|Vista]]"), /data-vault-src="foto\.jpg" alt="Vista" title="Vista"/);
  // A caption after a table.
  assert.match(
    html("| a |\n| - |\n| 1 |\n\n: Tabla 1. Datos"),
    /<p class="md-caption">Tabla 1\. Datos<\/p>/,
  );
});

test("external images can be turned off (shared views)", () => {
  const out = html("![x](https://tracker.test/p.gif)", { externalImages: false });
  assert.doesNotMatch(out, /<img/);
  assert.match(out, /<a href="https:\/\/tracker\.test\/p\.gif"/);
});

test("HTML passes through for the view to sanitize", () => {
  const out = html(
    "<details><summary>Más</summary>\n\nTexto **oculto**\n\n</details>\n\nPulsa <kbd>Ctrl</kbd>+<kbd>K</kbd>, H<sub>2</sub>O, x<sup>2</sup>, <u>subrayado</u>.",
  );
  assert.match(out, /<details><summary>Más<\/summary>/);
  assert.match(out, /<strong>oculto<\/strong>/);
  assert.match(out, /<kbd>Ctrl<\/kbd>/);
  assert.match(out, /<sub>2<\/sub>/);
});

test("a table of contents from [TOC] and [[_TOC_]], with GitHub-like anchors", () => {
  const source =
    "# Manual\n\n[TOC]\n\n## Instalación rápida\n\n### Paso 1: Docker\n\n## Instalación rápida\n\n## Uso";
  const out = renderMarkdown(source, { title: "Manual" });
  assert.deepEqual(
    out.headings.map((heading) => heading.slug),
    ["manual", "instalación-rápida", "paso-1-docker", "instalación-rápida-1", "uso"],
  );
  assert.match(out.html, /<nav class="md-toc"/);
  assert.match(out.html, /data-goto="instalación-rápida-1"/);
  // The title is not repeated in the document nor in its contents.
  assert.doesNotMatch(out.html, /data-goto="manual"/);
  assert.match(out.html, /<span id="md-manual" class="md-anchor"><\/span>/);
  assert.match(out.html, /<h3 id="md-instalación-rápida" class="md-h2">/);
  assert.match(html("[[_TOC_]]\n\n## A"), /<nav class="md-toc"/);
  // Links to a section of this note.
  assert.match(html("[ver](<#Paso 1: Docker>)"), /data-goto="paso-1-docker"/);
  assert.match(html("[ver](#uso)"), /data-goto="uso"/);
});

test("the outline ignores code and counts headings in quotes", () => {
  const headings = outline("# Uno\n```\n# no\n```\n> ## Dos\n\nTres\n====");
  assert.deepEqual(headings, [
    { level: 1, text: "Uno", slug: "uno" },
    { level: 2, text: "Dos", slug: "dos" },
    { level: 1, text: "Tres", slug: "tres" },
  ]);
  assert.equal(slugify("¿Qué es **Grafito**?"), "qué-es-grafito");
});

test("callouts, folding ones too", () => {
  const out = html(
    "> [!warning] Cuidado\n> No borres **nada**.\n\n> [!tip]-\n> Oculto\n\n> [!NOTE]\n> GitHub",
  );
  assert.match(
    out,
    /<aside class="md-callout md-callout-warning"><div class="md-callout-title"><svg[^>]*>[\s\S]*?<\/svg><span>Cuidado<\/span><\/div><div class="md-callout-body"><p>No borres <strong>nada<\/strong>\.<\/p>/,
  );
  assert.match(
    out,
    /<details class="md-callout md-callout-tip"><summary class="md-callout-title">[\s\S]*<span>Consejo<\/span>/,
  );
  assert.match(out, /md-callout-note[\s\S]*<span>Nota<\/span>/);
});

test("wiki links, note links, tags, highlight", () => {
  const exists = (name: string) => name === "Plan";
  const out = html(
    "Ver [[Plan|el plan]], [[Falta]], [otra](<Plan.md#Fase 2>) y #proyecto-x en ==rojo==; url https://a.test/#frag",
    {
      noteExists: exists,
    },
  );
  assert.match(out, /class="md-wiki" data-wiki="Plan">el plan</);
  assert.match(out, /class="md-wiki md-wiki-missing" data-wiki="Falta"/);
  assert.match(out, /data-wiki="Plan" data-wiki-anchor="fase-2"/);
  assert.match(out, /data-tag="proyecto-x">#proyecto-x</);
  assert.match(out, /<mark>rojo<\/mark>/);
  assert.doesNotMatch(out, /data-tag="frag"/);
  assert.match(
    out,
    /<a href="https:\/\/a\.test\/#frag" target="_blank" rel="noopener noreferrer">/,
  );
});

test("tasks map to their source lines", () => {
  const out = renderMarkdown(
    "---\nestado: borrador\n---\n# T\n- [ ] uno\n- [x] dos\n```\n- [ ] no\n```\n1. [ ] tres",
  );
  assert.deepEqual(out.tasks, [4, 5, 9]);
  assert.match(out.html, /<input type="checkbox" class="md-task" data-task="1" checked>/);
  assert.match(
    out.html,
    /<dl class="md-props"><div><dt>estado<\/dt><dd>borrador<\/dd><\/div><\/dl>/,
  );
});

test("footnotes and abbreviations", () => {
  const out = html(
    "El API[^1] usa HTML y JSON.[^nota]\n\n[^1]: Interfaz de programación.\n[^nota]: Ver anexo.\n\n*[HTML]: HyperText Markup Language\n*[API]: Application Programming Interface\n\n`HTML` sin cambios.",
  );
  assert.match(
    out,
    /<abbr title="Application Programming Interface">API<\/abbr><sup class="md-fnref"><a href="#fn-1" data-goto="fn-1" id="md-fnref-1">1<\/a><\/sup>/,
  );
  assert.match(out, /<abbr title="HyperText Markup Language">HTML<\/abbr>/);
  assert.match(out, /<code>HTML<\/code>/);
  assert.match(
    out,
    /<section class="md-footnotes"><ol><li id="md-fn-1">Interfaz de programación\./,
  );
  assert.doesNotMatch(out, /\*\[HTML\]/);
});

test("headings of every level and nested lists", () => {
  const out = html("#### Cuatro\n##### Cinco\n- a\n  - b\n    1. c");
  assert.match(out, /<h5 id="md-cuatro" class="md-h4">/);
  assert.match(out, /<h6 id="md-cinco" class="md-h5">/);
  assert.match(out, /<li>a<ul>\s*<li>b<ol>\s*<li>c<\/li>/);
});

test("tags: not link targets, HTML colors or URL fragments", async () => {
  const { extractTags } = await import("../../../src/domain/vault/links.ts");
  assert.deepEqual(
    extractTags(
      '#uno y (#dos) [ver](#seccion) <span style="color:#e11d48">x</span> https://a.test/#frag `#no`',
    ),
    ["uno", "dos"],
  );
});
