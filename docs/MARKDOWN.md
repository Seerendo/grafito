# Markdown in Grafito

Notes are CommonMark with GitHub Flavored Markdown, the same dialect VS Code
and GitHub read, plus what documentation needs: a table of contents, image and
table captions, callouts, footnotes, abbreviations and Mermaid diagrams. A note
written in VS Code looks the same in Grafito, and agents (MCP) read and write
it with the same rules (`markdown_guide`).

The renderer is `src/domain/vault/markdown.ts` (on `marked`); the view
(`components/vault/MarkdownView.tsx`) sanitizes its HTML with DOMPurify.

## Text

| Write                       | Shows                      |
| --------------------------- | -------------------------- |
| `**bold**` or `__bold__`    | **bold**                   |
| `*italic*` or `_italic_`    | _italic_                   |
| `***both***`                | **_both_**                 |
| `~~struck~~`                | ~~struck~~                 |
| `==highlight==`             | highlighted text           |
| `` `code` ``, ` `` a`b `` ` | code, also with a backtick |
| `\*`                        | a literal asterisk         |
| `snake_case_name`           | stays as is (no italics)   |

Headings go from `#` to `######`. A first `#` heading equal to the note's
title is not repeated under the title.

## Lists and tasks

`-`, `*` or `+` for bullets, `1.` for numbers, two spaces to nest. `- [ ]` and
`- [x]` are tasks: clicking the box in **Leer** ticks it in the text.

## Links

- `[[Other note]]`, `[[Other note|label]]`, `[[Other note#Section]]`
- `[label](<Other note.md#Section>)`: VS Code style links to notes also work
  (angle brackets when the name has spaces)
- `[label](#section-of-this-note)`: anchors are made as GitHub makes them:
  lowercase, spaces to hyphens, punctuation dropped (`## Paso 1: Docker` →
  `#paso-1-docker`); a repeated heading gets `-1`, `-2`…
- `https://…` links open in a new tab
- `#tag` at the start of a word filters the directory

## Table of contents

`[TOC]` (or `[[_TOC_]]`, as in Azure DevOps and GitLab) alone on a line draws
the note's headings as nested links. It updates by itself. In the editor:
**+ → Índice**.

## Images and captions

- `![alt text](https://…)`: an image from the web (not shown in shared views,
  where it would tell that site who reads; it becomes a link there)
- `![Plan](plan.png)` or `![[plan.png|Caption]]`: a picture of the vault by its
  name
- A line starting with `: ` right above or below the image, in the same
  paragraph, is its caption:

  ```markdown
  : **Figure 1.** Caption above
  ![Plan](plan.png)
  : Caption below
  ```

- `![x](a.png "Caption")`: the title is the caption too
- After a table, a paragraph `: Table 1. …` is its caption

In the editor: **+ → Imagen con leyenda**.

## Callouts

```markdown
> [!warning] Before upgrading
> Take a backup.
```

Kinds: `note`, `info`, `tip`, `important`, `success`, `question`, `warning`,
`caution`, `danger`, `bug`, `example`, `quote` (GitHub alerts and Obsidian
callouts). `[!tip]-` starts folded, `[!tip]+` unfolded.

## Footnotes and abbreviations

```markdown
The API[^1] speaks HTML.

[^1]: Application programming interface.

*[HTML]: HyperText Markup Language
```

Footnotes are listed at the end of the note with a link back. Each
abbreviation in the text (not in code) shows its meaning on hover.

## Code and diagrams

- ` ```ts ` colors nothing but names the language; ` ```ts title="app.ts" `
  names the file
- ` ```mermaid ` draws a diagram (flowchart `LR`/`TD`, sequence, gantt, class,
  ER, state, mindmap, timeline, C4). Several diagrams in a row are drawn one
  after another. Wide diagrams keep their size and scroll sideways instead of
  shrinking; colors follow Grafito's theme; a diagram with an error shows the
  error and its source. Labels with punctuation are quoted for you
  (`A[Paso (1)]`).

## Properties

A `---` block at the very top (`key: value` lines) shows as properties.

## HTML

Raw HTML is allowed: `<details><summary>`, `<kbd>`, `<sub>`, `<sup>`, `<u>`,
`<br>`, `<span style="color:…">`, `<figure>`, `<img>`, tables… Markdown inside
an HTML block needs a blank line around it, as in CommonMark. Scripts, forms,
frames, `<style>` and event attributes are removed, and inline styles cannot
position anything over the page.

## For agents (MCP)

- `markdown_guide`: this syntax, in short
- `note_outline`: a note's sections with their anchors, offsets and lengths
- `read_note` with `offset`: read one section of a long document
- `update_note_section`: replace one section's text, leaving the rest as it is
