# Graph (Grafeno)

Grafito uses **Grafeno**, a graph engine, for the graph, the links between
documents and the mentions of a document. Postgres stays the source of truth
for notes, files and portfolios; Grafeno holds their links, resolved, so
neither the browser nor the server has to read every document to draw the
graph or to list who links to a note.

With **Salud** on, a namespace apart (`….clinic`) holds who is the father, the mother or the spouse of whom, by ids
and with no name. No screen reads it yet.

## Turn it on or off

With Docker Compose the `grafeno` service starts with everything else and
Grafito uses it; nothing else is needed. Change its token in `.env`:

```dotenv
GRAFENO_TOKEN=a-long-random-value
```

The graph is on when all of these hold:

- **Administración → Extensiones → Grafo** is on.
- `GRAFENO_URL` is set (`http://grafeno:7810` in `docker-compose.yml`).
- Grafeno answers (checked every 10 s).
- The person's role has **Ver el grafo**.

Otherwise the graph button, **Ctrl+G**, the graph of a share or public link
and the **Menciones** section hide, and the rest of Grafito works as usual.
Links written in a note and the links panel of the open document do not
depend on Grafeno.

| Variable                   | Purpose                                               | Default                       |
| -------------------------- | ----------------------------------------------------- | ----------------------------- |
| `GRAFENO_URL`              | The engine's address. Empty turns the graph off       | `http://grafeno:7810`         |
| `GRAFENO_TOKEN`            | Token shared by Grafito and the engine                | `grafito-grafeno-cambia-esto` |
| `GRAFENO_NAMESPACE_PREFIX` | Prefix of each vault's namespace, to share one engine | `grafito-`                    |

Without Docker (`npm run dev`), run an engine on this machine and point
`GRAFENO_URL` at it, for example `GRAFENO_URL=http://127.0.0.1:7810`.

The image (`docker/grafeno/Dockerfile`) installs the official static Linux
build of a Grafeno release and checks it against the checksums written in the
Dockerfile (Grafeno 0.10.1 now). To move to another release, change
`GRAFENO_VERSION` and both checksums there (the `.sha256` files of that
release) and the `image:` tag in `docker-compose.yml`.

A newer engine opens the files of an older one. Since 0.6 it stores records
compressed and indexes each namespace by itself, but only in namespaces it
creates; namespaces made by an earlier release keep only explicit indexes
(the engine says so in its log). Bring them over once, with the service
stopped; the migration keeps a copy of the file first
(`grafeno.redb.before-….redb`):

```bash
docker compose stop grafeno
docker run --rm -v grafito_grafito_grafeno:/data --entrypoint grafeno grafito-grafeno:0.10.1 \
  storage apply --indexing automatic --encoding compressed --verify --compact
docker compose start grafeno
```

Since the graph is a copy of what Postgres holds, deleting the volume and
letting Grafito copy the vaults again works too.

### The SDK

Grafito talks to Grafeno through its TypeScript SDK, `@grafenodb/client`. Its
version is pinned in `package.json`, like the engine's in its Dockerfile, so
two builds of the same commit are the same; move both on purpose. At runtime Grafito checks with `connect()` that the SDK and the
engine share an API version. If the SDK does not speak the running
engine's API, the graph turns off and **Monitorización y logs → Grafo** says
why, with the SDK version in this build; the rest of Grafito keeps working.

## How vaults get there

- Each vault is one namespace in Grafeno (`grafito-<owner id>`).
- Every vault write takes a new revision (`vault_state`). A background pass
  (`src/server/graph/sync.ts`) writes the notes, files and portfolios whose
  revision is newer than what `graph_sync` says Grafeno holds, and records the
  new revision. A write shows in the graph about a second later.
- The pass starts with the app's first request of any kind (a page, an MCP or
  REST call; `src/server/background.ts`), so it runs after a restart even when
  nobody opens the web app.
- One replica copies at a time (`claimJob`), so several app instances can
  run.
- A vault Grafeno does not hold yet is copied whole. While that runs, its
  graph fills in by itself.
- If the engine loses its data (a new volume, a restore), the pass notices the
  missing namespaces within five minutes and copies those vaults again.
  Namespaces of deleted accounts are dropped.

The projects of **Proyectos** go in one namespace of their own (`grafito-.projects`), with ids and edges
only and no text. See [PROJECTS-ENGINE.md](PROJECTS-ENGINE.md), 6.10.

Grafeno's data can always be rebuilt from Postgres, so it is not part of the
backups. **Administración → Monitorización y logs → Grafo** shows how many
vaults are up to date, whether the engine answers and its version, and
**Reconstruir** copies every vault again.

## The model

Grafito ids are not UUIDs, so each record has a UUID derived from its kind
and id, and keeps its own id in the `gid` property.

| Node        | What it is                                          |
| ----------- | --------------------------------------------------- |
| `Note`      | A Markdown note                                     |
| `File`      | A file or a table                                   |
| `Portfolio` | A portfolio                                         |
| `Title`     | A title as `[[links]]` name it (lower case)         |
| `Ref`       | A link target: a record of the vault, or of a share |

| Edge                  | From → to            | Meaning                                    |
| --------------------- | -------------------- | ------------------------------------------ |
| `titled`              | Note or File → Title | Its own title                              |
| `is`                  | any record → Ref     | Its own link target                        |
| `wiki`                | Note → Title         | A `[[link]]` in its text                   |
| `referencia`, `llama` | any record → Ref     | A manual link; `anchor` holds a PDF phrase |

Links point at a `Title` or a `Ref`, not at the target itself. A link to a
note written before that note exists, renamed or restored from the trash
resolves without rewriting the note that links to it:

```text
MATCH (a)-[:wiki]->(:Title)<-[:titled]-(b) RETURN a.gid, b.gid
```

A link to something in another person's share points at a `Ref` with the
`share` property; the browser resolves it with the shared trees it already
has, as before.

## Communities and importance

Grafeno also analyses each vault (`src/server/graph/analysis.ts`):

- **Communities:** Louvain finds groups of documents linked more among
  themselves than with the rest. The twelve largest each get a colour in the
  graph, and the layout pulls each group together.
- **Importance:** PageRank scores each document by the links it receives and
  by how important their sources are. More important documents are drawn
  larger.

Links go through `Title` and `Ref` nodes, so PageRank on them would score
those nodes instead of the documents. Each analysis first writes direct
`linked` edges between documents (as resolved at that moment), then runs
Louvain and PageRank on them in Grafeno and stores the result on the nodes.
Grafito keeps the result in `graph_analysis` (migration 0039), so every app
instance shows the same one and a document written since keeps its colour
until the next analysis.

A vault is analysed again only when it changed and at most every 30 s,
during the background pass. On 8,000 documents and 25,000 links an analysis
takes about five seconds, most of it writing the `linked` edges. A share or
public link only receives the communities of the documents it shows.

The legend in a corner of the graph says what each colour is: the deepest
folder that holds most of the community's documents or, when they are spread
over many, its most important document (`domain/vault/graph-groups.ts`).
Choosing one highlights its documents.

**Comunidades** in the graph's toolbar turns the colours and sizes off or on
in that browser. **Administración → Monitorización y logs → Grafo** shows how
many vaults have been analysed; **Reconstruir** also analyses them again.
The 2D canvas used without WebGL2 draws every node alike.

## Orphans, bridges and related documents

- **Huérfanas** in the graph's toolbar highlights the notes and files with
  no link at all, in or out, and dims the rest. They are counted in the
  browser from the links it already has.
- **Puentes** highlights the documents that join groups most: Grafeno's
  betweenness (how many shortest paths between documents cross each one),
  computed in the background analysis with a sample of 1,024 starting
  documents so it stays fast on large vaults. The top 2 % are shown, from 3
  to 50.
- **Relacionadas**, in the details panel under **Menciones**, lists up to
  five documents worth linking to the open one: they share neighbours with
  it and are not linked to it yet (Grafeno's link prediction, Adamic-Adar,
  on the links of the last analysis). It comes with the mentions, in the
  same request, and in a share lists only what the reader can see. A vault
  not analysed yet has no suggestions.

Migration 0040 steps every stored analysis one revision back, so vaults
analysed before bridges existed are analysed again while their colours keep
showing.

## Through MCP

Grafito's MCP server (README, «MCP server») has four read-only graph tools
(`server/mcp/tools/graph.ts`), offered with the role's **Ver el grafo**:

| Tool              | Answers                                                                                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `graph_overview`  | The main communities with their most important documents, the top bridges and the orphans, of the Carpeta Personal or of a share |
| `graph_neighbors` | What is 1 to 3 links from a document, and for the direct ones who links to whom and how                                          |
| `graph_path`      | The shortest chain of links between two documents, each step with its kind and direction                                         |
| `graph_related`   | Documents worth linking to one (link prediction)                                                                                 |

They go through the MCP corpus, so a document is found by id or title and a
share or workspace only shows what that person sees. Without the graph they
say it is unavailable.

Grafeno also ships an MCP server of its own, but it is not the one to use with
Grafito: it runs over stdin and opens the database file itself, which the
running `grafeno` service already holds; its tools write agent memories, while
here Grafeno is a copy rebuilt from Postgres; and it knows namespaces, not
Grafito's shares and workspace grants.

## Neighbourhood and paths

- **Buscar en el grafo** finds a document or a portfolio by words of its title,
  without minding accents, and highlights it with what it is linked to.
- **Solo relaciones** hides the portfolios, the links to them and the documents
  with no other link. In a vault whose documents are linked to their folder,
  those links draw the folder tree and hide the rest. It is offered when the
  graph has portfolios, and remembered in that browser.
- **Entorno** shows the selected document and what is 1, 2 or 3 links away
  from it, following links in either direction.
- **Camino** finds the shortest chain of links from the selected document to
  another one, chosen by title or with Shift+click in the graph. The chain is
  listed above the graph (each step opens its document) and highlighted in
  the graph, with the rest dimmed. In **Entorno** the whole chain stays shown,
  however far it goes.

All of it works in the browser on the links the graph already received from
Grafeno, so they answer at once and always match what is drawn. Asking the
engine instead would cost a round trip and, through the `Title` nodes, find
false shortcuts between notes that only link to the same title.

## Drawing

The browser draws the graph on the GPU with cosmos.gl (WebGL2,
`components/vault/GraphGpu.tsx`): the force layout and the drawing of points
and links run in shaders, so a graph of tens of thousands of documents stays
fluid. On an RTX 4060 laptop, 8,000 documents and 25,000 links draw at
60 frames per second once laid out, where the former 2D canvas drew 2.

- Notes are circles, files and tables squares, portfolios diamonds; a shared
  target has a fainter border. **referencia** links are dashed and **invoca**
  links dotted.
- Labels are drawn on a 2D canvas on top, only for the points cosmos.gl
  samples on screen, plus the selected document and its neighbours.
- A mostly new layout is computed on the GPU before its first frame and
  framed once; when it settles, the camera glides once to the selected
  document and its neighbours, unless you zoomed or panned meanwhile. Todo,
  Entorno and Camino keep where each document was, so switching between them
  does not jump the camera.
- The documents of a new graph grow into place, and one that joins later grows
  next to what it is linked to. Colours and sizes change gradually when a
  document, a path or the communities are chosen. With the system's **reduce
  motion** setting, all of it is immediate, also in 3D.
- Drag a document to move it; it stays where it is dropped. Links use the
  faint text colour, so they read on dark themes.
- The library loads only when the graph opens. The first opening in a
  browser compiles its shaders (about a second); the browser keeps them.
- Without WebGL2 (some virtual machines or remote desktops), the former 2D
  canvas draws the graph.

## 3D

**3D** in the graph's toolbar shows the same graph in three dimensions
(`components/vault/Graph3d.tsx`, three.js). Drag to orbit, right-drag or
Shift+drag to pan, the wheel to zoom. The choice is remembered in that
browser.

- The force layout runs in a Web Worker (`graph3d.worker.ts`, d3-force-3d):
  documents repel, links pull, and the documents of one community pull
  towards their group's centre, so each community takes its own region of
  space.
- Notes are spheres, files and tables cubes, portfolios octahedra; each kind
  is one instanced mesh, and all links are one line geometry, so a large
  vault is a handful of draw calls. On an RTX 4060 laptop, 8,000 documents
  and 23,000 links draw at about 58 frames per second, settling in about 20 s
  without slowing the page.
- Communities, importance, the selected document, Camino, Huérfanas,
  Puentes, Entorno, clicks, Shift+click and the camera buttons work as in 2D.
- A new layout settles most of the way in the worker before it is first
  shown, is framed once, and glides once to the selected document when it
  settles. The zoom buttons glide too; the wheel zooms at full frame rate.
- The worker needs longer than a frame for each step of a large graph, so the
  drawing glides towards its latest positions (`domain/vault/graph-motion.ts`)
  instead of jumping from one to the next. Once everything arrives nothing is
  drawn until something changes.
- **Efectos** (on by default, remembered in that browser) adds light around the
  graph (`graph3d-ambience.ts`): a halo around each document, pulses that
  travel along up to 420 links in their direction, a reticle around the
  selected document and faint dust behind. With a document or a path selected
  only its links carry pulses. After 6 seconds without touching the graph the
  camera turns slowly, until it is touched. With **reduce motion** there are no
  effects. Without them, or with the window minimized or behind another one,
  nothing is drawn while nothing changes.
- three.js and the worker load only when 3D is turned on. If a new version
  was deployed while the tab stayed open, the view says to reload the page.

## Search

Grafeno is also Grafito's search engine for what is uploaded to the vault:
notes, tables and files. It does not depend on **Extensiones → Grafo**,
only on `GRAFENO_URL` and the engine answering. Postgres keeps the documents
and is read by id, never searched as text: it holds no text index on them
(migration 0055). Mail, the short log and the audit are not sent to Grafeno.

- The indexing pass (Monitorización y logs → Indexación) writes each
  document's title and text to a namespace per vault,
  `text~grafito-doc-<owner>`, apart from the graph's, with a full-text index
  (`text`, analyzer `simple`: every word, case and accents ignored). Node ids
  are the documents' own ids, so a hit needs no lookup.
- Notes go in batches, one request per owner; files one by one, after their
  text is extracted (PDF, Word, Excel, PowerPoint, OpenDocument, text).
- Each vault keeps a mark (`index_state.rev`): every document at or below
  that revision is indexed. A pass looks only at vaults whose revision moved
  past their mark, and in each only at what changed above it, through the
  `(user_id, rev)` index; an idle pass reads a few rows however large the
  vaults are. A revision is reserved before its document is written, so of
  several documents saved at once one may appear below a revision already
  read: the mark follows a minute behind (`server/index/mark.ts`) and every
  pass looks again above it. Every half hour a slower check compares every
  document with the index, for a write that took longer than that.
- Only what the administration panel allows is indexed: **Fuentes → Notas y referencias** on, and an extension not listed under **Seguridad → Subir sin indexar**. A file with no text Grafito reads (a photo,
  a scan, an old `.doc`, a damaged file) is skipped, not counted as an error:
  the board shows it under **Omitidos**, and search does not find it by its
  content (the title search still does).
- A search sends the phrase's words in order, the last as a prefix while it
  is being typed (`reunión de coord` → `+"reunión de" +coord*`). Grafeno
  returns the documents best first; Grafito reads their text by id and shows
  each occurrence with the words around it.
- Renaming a note looks for its wiki links in the notes Grafeno finds plus
  those changed since their last indexing. Without Grafeno it reads the
  owner's notes page by page and matches them in the app.
- While Grafeno is missing or does not answer, nothing is indexed (the board
  says so and the documents wait) and search says it is unavailable. The
  pass resumes by itself when Grafeno is back.
- A vault Grafeno does not hold (first start, a new or restored volume) is
  indexed again by itself after its first search. Spaces of owners that are
  gone are dropped every five minutes.

Grafeno matches words from their start: a piece from the middle of a word
(`texts` inside `contexts`) is not found, and `reunion` finds `reunión`.

Measured on the test stack with 3,000 notes (10 MB of text), the same 150
searches against the previous scan of every document in Postgres:

| Searches                         | Same documents | Postgres scan (median) | Grafeno (median) |
| -------------------------------- | -------------- | ---------------------- | ---------------- |
| Phrases of 2 to 4 words          | 47 of 50       | 759 ms                 | 69 ms            |
| Typing (last word cut short)     | 20 of 20       | 760 ms                 | 151 ms           |
| Without accents                  | 15 of 15       | 699 ms                 | 106 ms           |
| Symbols (`docker-compose.yml`)   | 14 of 15       | 673 ms                 | 195 ms           |
| A piece from the middle of words | 2 of 20        | 745 ms                 | 11 ms            |

Every difference is a match inside a longer word.

## What reads it

| Where                               | Server function             |
| ----------------------------------- | --------------------------- |
| Graph of the vault                  | `graphEdges`                |
| Graph of a share or workspace       | `graphEdges` with `shareId` |
| Graph and mentions of a public link | `publicGraph`               |
| Menciones of the open document      | `graphIncoming`             |

Access is checked before any read: a share answers only with links between
records the caller can see, and a workspace member sees only the folders
granted to them.
