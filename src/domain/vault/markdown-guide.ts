/**
 * The Markdown Grafito draws, as agents read it (MCP markdown_guide) and as docs/MARKDOWN.md
 * explains it. Kept short: an agent pays for every word.
 */
export const MARKDOWN_GUIDE = `Markdown de Grafito (CommonMark + GitHub Flavored Markdown, como VS Code o GitHub):

Texto: **negrita** o __negrita__, *cursiva* o _cursiva_, ***las dos***, ~~tachado~~, ==resaltado==, \`código\` (con \`\` dos \`\` si dentro hay una comilla invertida), \\* para escribir un asterisco.
Encabezados: # a ######. El primer # igual al título de la nota no se repite.
Listas: -, * o +; 1. numeradas; sangría de 2 espacios para anidar; - [ ] y - [x] tareas.
Enlaces: [texto](https://…), [[Otra nota]], [[Otra nota|texto]], [[Otra nota#Sección]], [texto](<Otra nota.md#Sección>), [texto](#sección-de-esta-nota). Anclas como GitHub: minúsculas, espacios a guiones, sin signos (## Paso 1: Docker → #paso-1-docker).
Etiquetas: #proyecto al principio de una palabra.
Índice: [TOC] o [[_TOC_]] solo en una línea dibuja la tabla de contenidos con enlaces a cada encabezado.
Imágenes: ![texto alternativo](https://…) o un archivo de la bóveda por su nombre: ![Plano](plano.png) o ![[plano.png|Leyenda]].
Leyendas: una línea que empieza por ": " justo encima o debajo de la imagen (en el mismo párrafo) es su leyenda; ![x](a.png "Leyenda") también. Tras una tabla, un párrafo ": Tabla 1. …" es su leyenda.
Tablas: | a | b | con | :-- | --: | para alinear.
Avisos: > [!note] Título, y las líneas siguientes con >. Tipos: note, info, tip, important, success, question, warning, caution, danger, bug, example, quote. [!tip]- se muestra plegado, [!tip]+ desplegado.
Notas al pie: texto[^1] y en otra línea [^1]: explicación.
Abreviaturas: *[API]: Application Programming Interface en una línea; cada API del texto muestra su significado.
Código: \`\`\`lenguaje y \`\`\`ts title="archivo.ts" para darle nombre. \`\`\`mermaid dibuja diagramas (flowchart LR/TD, sequenceDiagram, gantt, classDiagram, erDiagram, stateDiagram, mindmap, timeline); si una etiqueta lleva signos, entre comillas: A["Inicio (v2)"].
Propiedades: un bloque --- clave: valor --- al principio de la nota.
HTML: se permite (<details><summary>, <kbd>, <sub>, <sup>, <u>, <br>, <span style="color:…">, <img>, <figure>); no se ejecutan scripts ni formularios.
Para leer o cambiar una parte de un documento largo: note_outline da sus secciones; read_note con offset lee desde una; update_note_section reemplaza solo una.`;

export const MARKDOWN_GUIDE_EN = `Grafito's Markdown (CommonMark + GitHub Flavored Markdown, as in VS Code or GitHub):

Text: **bold** or __bold__, *italic* or _italic_, ***both***, ~~struck~~, ==highlight==, \`code\` (with \`\` two \`\` if a backtick is inside), \\* for a literal asterisk.
Headings: # to ######. A first # equal to the note's title is not repeated.
Lists: -, * or +; 1. numbered; indent 2 spaces to nest; - [ ] and - [x] tasks.
Links: [text](https://…), [[Other note]], [[Other note|text]], [[Other note#Section]], [text](<Other note.md#Section>), [text](#section-of-this-note). Anchors as in GitHub: lowercase, spaces to hyphens, no punctuation (## Step 1: Docker → #step-1-docker).
Tags: #project at the start of a word.
Contents: [TOC] or [[_TOC_]] alone on a line draws the table of contents with links to each heading.
Images: ![alt text](https://…) or a vault file by its name: ![Plan](plan.png) or ![[plan.png|Caption]].
Captions: a line starting with ": " right above or below the image (same paragraph) is its caption; ![x](a.png "Caption") too. After a table, a paragraph ": Table 1. …" is its caption.
Tables: | a | b | with | :-- | --: | to align.
Callouts: > [!note] Title, then lines starting with >. Kinds: note, info, tip, important, success, question, warning, caution, danger, bug, example, quote. [!tip]- starts folded, [!tip]+ unfolded.
Footnotes: text[^1] and on another line [^1]: explanation.
Abbreviations: *[API]: Application Programming Interface on a line; each API in the text shows its meaning.
Code: \`\`\`language and \`\`\`ts title="file.ts" to name it. \`\`\`mermaid draws diagrams (flowchart LR/TD, sequenceDiagram, gantt, classDiagram, erDiagram, stateDiagram, mindmap, timeline); quote a label with punctuation: A["Start (v2)"].
Properties: a --- key: value --- block at the top of the note.
HTML: allowed (<details><summary>, <kbd>, <sub>, <sup>, <u>, <br>, <span style="color:…">, <img>, <figure>); scripts and forms never run.
To read or change part of a long document: note_outline gives its sections; read_note with offset reads from one; update_note_section replaces just one.`;
