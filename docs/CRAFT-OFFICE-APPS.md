# Evaluation: WordCraft, DeckCraft and GridCraft as Office editors

_Analysis only, 2026-12-09. Nothing in Grafito was changed. Repositories were
cloned read-only into a scratch folder; none of their scripts or builds were
run._

## Questions

1. Can these apps be integrated into Grafito to **create new** documents,
   presentations and spreadsheets from Grafito, not only edit existing files?
2. Could they **replace Collabora** if adapted for collaborative work
   (simultaneous editing, cursors, conflicts, history)?

## Short answer

- **Creating new files does not need these apps.** Grafito can add "New
  document / spreadsheet / presentation" today on top of Collabora: write a
  blank `.docx`/`.xlsx`/`.pptx` into the vault and open it in the existing
  editor. That is one to two days of work and keeps full fidelity, versions,
  shares and real-time co-editing.
- **The Craft apps could be embedded** as a single-user, in-browser editor
  (WebAssembly, iframe, same-origin `postMessage` contract). That is a
  realistic, optional addition for installs that run without Collabora
  (`docker-compose.lite.yml`), once the apps leave alpha.
- **They cannot replace Collabora in any foreseeable plan.** None of them has
  co-authoring; their document models are plain Rust structures with an
  undo stack, not CRDTs; adding real-time collaboration means building a sync
  engine per app inside three fast-moving, alpha-stage codebases. Estimated in
  engineer-months per app, with high risk.

**Recommendation:** keep Collabora as the Office editor. Build "create new" on
Collabora now (phase 1). Treat the Craft apps as an optional, flag-gated,
single-user editor for Collabora-less installs, and re-evaluate in about six
months (phase 3 gate). Do not plan to replace Collabora.

## The repositories

The task named `storytold/gridcrafty`; that repository does not exist. The
spreadsheet app of the same family is
[`storytold/gridcraft`](https://github.com/storytold/gridcraft), evaluated
here. All three belong to the "ArtCraft Crafting Apps" family and share the
[`storytold/craft-libs`](https://github.com/storytold/craft-libs) libraries.

### Common traits

| Aspect                                | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| License                               | `MIT OR Apache-2.0` (each repo and craft-libs). Bundled assets (fonts, icons, dictionaries) are listed per file in `ATTRIBUTION.md`, mostly OFL/CC0/Apache.                                                                                                                                                                                                                                                                                          |
| Compatibility with Grafito (AGPL-3.0) | Compatible: permissive code can be combined with and distributed under AGPL. Keep their `LICENSE-*`, `NOTICE` and `ATTRIBUTION.md` next to any bundled build. Apache-2.0's patent clause is also AGPL-3.0-compatible.                                                                                                                                                                                                                                |
| Stack                                 | Pure Rust. UI is [egui](https://github.com/emilk/egui) (immediate mode), rendered on a `<canvas>` through wgpu: WebGPU with a WebGL2 fallback. Engine-first Cargo workspaces with enforced layers (model → file formats → engine with commands and undo → MCP → egui UI → apps).                                                                                                                                                                     |
| Targets                               | Desktop (macOS, Windows, Linux, BSD), CLI, and a web build (`apps/*-web`, built with Trunk to wasm).                                                                                                                                                                                                                                                                                                                                                 |
| Embedding                             | Not a React component. The web build is a standalone page meant to be framed: `?host=parent` turns on the **craft-web-host** contract (see below). There is no server component; everything runs in the browser.                                                                                                                                                                                                                                     |
| Automation                            | Every UI action is a command with a stable id and JSON params (WordCraft 422, DeckCraft 200+). Exposed through a CLI, a JSON control channel, an MCP server, and in the browser as `window.<app>.execute(...)` (**craft-web-api**).                                                                                                                                                                                                                  |
| Collaboration                         | **None.** WordCraft's `docs/gaps.md`: "no cloud storage, no real-time co-authoring". GridCraft's `docs/gaps.md` §16: "No co-authoring … (co-authoring scope needs the owner)". DeckCraft lists co-authoring as out of scope. craft-libs has a `craft-review` crate with presence widgets (people bar, remote cursors) over an app-supplied `CollabTransport`, explicitly "no network", and no document sync; none of the three apps wires it in yet. |
| How it is built                       | Repos created 2026-10-07. Thousands of commits in two months, a large share by bots and AI agents (commit trailers credit AI models; a bot is a top committer in WordCraft). Version numbers 0.20–0.21, nightly releases daily. Fast, but young and churning.                                                                                                                                                                                        |

### The embedding contract (craft-web-host)

The web builds share one host protocol (`craft-libs/crates/web-host`):

- The host page frames the app with `?host=parent`. Only a **same-origin**
  parent is heard; with a parent on another origin the app runs as if
  unframed. Grafito would therefore serve the app's static files from its own
  origin (for example `/craft/wordcraft/`).
- Messages: app → host `ready`, `save {name, bytes, id}`, `dirty`, `failed`,
  `handoff`; host → app `host`, `open {name, bytes | file}`, `saved {id}`,
  `fonts`, `handoff-done`.
- So "open bytes from the vault, receive bytes on save" maps directly onto
  Grafito's blob storage and `replaceFile`. This is the cleanest part of the
  whole picture.
- Missing for Grafito: no **read-only** mode is exposed to the host (no
  read-only flag in the web shells or the contract); a read-only share would
  have to ignore `save` messages, which is poor UX. No identity, presence or
  locking in the contract.

### WordCraft (documents)

| Aspect   | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Formats  | `.docx` read/write (native), `.dotx` templates, legacy `.doc` import, `.odt`, `.rtf`, `.html`, `.md`, `.tex`, `.txt` import/export, PDF export.                                                                                                                                                                                                                                                                                                                 |
| Fidelity | The most mature of the three. `docs/file-format-parity.md` tracks OOXML element by element with round-trip tests (tables, fields, tracked changes with `w:date`/`w16du:dateUtc`, numbering, sections, Strict OOXML). Known losses: some objects (3D models are "dropped on read, not preserved on save"); macros only preserved in `.docm`; fields it cannot evaluate keep their cached result. Its own estimate: about 60% "ready for real work" against Word. |
| Features | Ribbon UI, styles, tables, track changes, comments, TOC/footnotes/citations, mail merge, spelling (English, Polish), 27 UI languages including Spanish.                                                                                                                                                                                                                                                                                                         |
| Maturity | ~6,300 commits, ~447k lines of Rust, ~7,200 `#[test]` functions, ~800 tests in `cargo xtask ci`. 19k stars, ~4,100 open issues + PRs. Stage: alpha; "~150–230 h away" from beta by its own roadmap.                                                                                                                                                                                                                                                             |
| Weight   | Web release zip 44 MB (wasm, fonts, language data).                                                                                                                                                                                                                                                                                                                                                                                                             |

### DeckCraft (presentations)

| Aspect   | Finding                                                                                                                                                                                     |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Formats  | `.pptx` read/write, `.potx`/`.ppsx`, legacy `.ppt/.pot/.pps` import only. **No `.odp`**, no macro-enabled formats. PDF, PNG/JPEG, GIF export.                                               |
| Fidelity | Round-trip tested against "an owned corpus of decks we author"; its own words: "Not measured against PowerPoint renders or decks from outside this repo". File-format dimension ~58% ready. |
| Features | Masters/layouts, themes, 150+ shapes, charts, SmartArt basics, media, transitions and animations, slide show and presenter view.                                                            |
| Maturity | ~3,100 commits, ~177k lines, ~2,300 tests. 5k stars, ~1,100 open issues + PRs. Stage: alpha, README badge "early development", ~55% ready for real work.                                    |
| Weight   | Web release zip 14 MB. Desktop build needs ALSA for audio; not relevant for the web build.                                                                                                  |

### GridCraft (spreadsheets)

| Aspect   | Finding                                                                                                                                                                                                                                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Formats  | `.xlsx` native read/write, CSV/TSV; `.xls` import (values, formulas, number formats); XLSB and **ODS data import only** (no ODS write).                                                                                                                                                                                           |
| Fidelity | Styles, formulas (dynamic arrays), tables, conditional formats, validation, charts, sparklines, pivot tables round-trip; pass-through keeps custom XML, external links, connections, query tables, OLE objects. Its own estimate: ~50% ready for real work; file exchange with Excel users is one of the largest remaining items. |
| Features | 514/523 worksheet functions, LET/LAMBDA, pivots, 17 chart types, Solver, Python cells.                                                                                                                                                                                                                                            |
| Maturity | ~4,500 commits, ~347k lines, ~5,500 tests. 8k stars, ~2,800 open issues + PRs. Stage: alpha, ~160–240 h from beta.                                                                                                                                                                                                                |
| Weight   | Web release zip 14 MB.                                                                                                                                                                                                                                                                                                            |

### Fit with Grafito's file types

Grafito's Office editor opens `.docx .doc .xlsx .xls .pptx .ppt .odt .ods .odp
.rtf .csv`. The Craft apps would cover `.docx` (read/write), `.odt` and `.rtf`
(read/write), `.xlsx` and `.csv` (read/write), `.pptx` (read/write); `.doc`,
`.xls`, `.ppt` and `.ods` open but save as another format; `.odp` is not
supported at all.

## How Grafito works today with Collabora

(`src/server/office.ts`, `src/server/office.functions.ts`,
`src/routes/wopi/files/*`, `src/components/vault/OfficeEditor.tsx`,
`docs/OFFICE.md`, `ARCHITECTURE.md` § Office editor.)

- **Opening:** `officeSession` checks `notes.read`/`notes.edit` and share
  grants, picks the edit or view action from Collabora's discovery, and signs
  a 10-hour token (document, owner, user, display name, write flag, page
  origin, share id). `OfficeEditor` posts it to the editor in an iframe via a
  POST form (token never in a URL).
- **WOPI:** `CheckFileInfo` (`/wopi/files/:id`) and `GetFile`/`PutFile`
  (`/wopi/files/:id/contents`). Share grants are rechecked on every request;
  edit rights on every save.
- **Storage and versions:** each save is a new blob (`putBlob`), scanned by
  ClamAV, then `replaceFile` swaps the key with compare-and-set and records a
  file version. Editor autosaves within 10 minutes are grouped; explicit saves
  get their own version. The original upload is kept as baseline.
- **Conflicts:** `X-COOL-WOPI-Timestamp` against `updated_at`; a stale editor
  gets a 409 and Collabora offers reload or overwrite. Restoring a version
  reloads open editors.
- **Collaboration:** Collabora itself hosts one session per document: several
  people on the same `WOPISrc` edit together with cursors and names
  (`UserFriendlyName`), and Collabora serialises saves. Grafito gets real-time
  co-editing without any code of its own.
- **Gateway:** nginx serves Collabora on Grafito's origin (`/browser/`,
  `/hosting/`, `/cool/` with WebSocket), rewriting CSP `frame-ancestors`.
- **Around it:** MCP and search read Office text with `office-text.ts`
  (independent of the editor); WebDAV and downloads use the same blobs; PDF
  signing is a PDF feature, not tied to Office. The CODE image runs in
  `home_mode` (limited concurrent connections/documents); the lite compose
  turns Collabora off.
- **What Grafito cannot do today:** create a new Office file from the UI. The
  only "new" entries are notes, drawings and LaTeX documents.

## Feasibility

### 1. Creating new documents

| Option                             | Work                                                                                                                                                                                                                                                                                              | Result                                                                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **A. Blank templates + Collabora** | Ship three small blank files authored by us (`blank.docx`, `blank.xlsx`, `blank.pptx`, optionally ODF), add "New document / spreadsheet / presentation" to `HomeBoard` and `RowContextMenu`, create the vault entry with the blob (same path as an upload, ClamAV included), open `OfficeEditor`. | Full fidelity, versions, shares, co-editing, all on what exists. 1–2 days with tests. Works only where Collabora is on. |
| B. Craft apps create and save      | Embed the web builds (below); a new file is an empty `open` or no `open` at all, the first `save` creates the blob.                                                                                                                                                                               | Works without Collabora, single user, alpha-quality output. Weeks (phase 2).                                            |

Option A answers question 1 by itself. The Craft apps only add value for
installs without Collabora.

### 2. Replacing Collabora

What would be lost by switching today:

- **Real-time co-editing**, cursors and presence (Collabora has them; the
  Craft apps have none).
- **Fidelity:** LibreOffice's mature import/export versus alpha converters
  that grade themselves at 50–60% "ready for real work"; `.odp` unsupported;
  `.doc/.xls/.ppt/.ods` only importable.
- **Read-only view** for read-only shares and roles (not in the host
  contract).
- **Server-side conflict handling** (WOPI timestamp, locks are possible).
- Browser reach: the Craft apps need WebGPU or WebGL2 and a capable machine
  (a 14–44 MB wasm download, all rendering on the client); Collabora renders
  tiles on the server and works on weak clients.

What would have to be built for collaboration, per app:

1. **A shared document model.** Today: Rust structs + undo stack. Options:
   - _CRDT_ (Yrs, the Rust Yjs; or Automerge/Loro): map every model type
     (runs, tables, styles, sheets with formula graph, slides with shapes and
     animations) onto CRDT types. In practice a rewrite of each engine's model
     layer, which upstream is changing daily.
   - _Command relay with a server sequencer_: clients send the existing
     command ids + params, a server orders them and broadcasts; clients
     rebase local pending commands. Commands carry positions (paragraph and
     offset, cell range, shape id), so concurrent edits need operational
     transforms per command type (422 in WordCraft alone). Lower ceiling,
     still large.
   - _Lock-based_ (one editor at a time, others view): simplest, but that is
     not "simultaneous editing".
2. **A sync server**: WebSocket service with document sessions, persistence
   of the op log or CRDT updates, snapshots to `.docx/.xlsx/.pptx` into the
   vault (for versions, WebDAV, MCP, downloads), auth with Grafito tokens and
   share rechecks. Probably a Rust service running the engines headless, so a
   new container next to `app`.
3. **Presence and cursors** in each egui UI (craft-review's `PeopleBar` and
   `RemoteCursors` exist as widgets; the transport and the anchoring of
   cursors to document positions do not).
4. **Permissions in the client**: read-only mode, comment-only mode.
5. **History**: map op logs or snapshots onto `vault_doc_version`, keep
   restore semantics (restore must reach live sessions).
6. **Maintenance**: either a fork of three repos that move by hundreds of
   commits a week, or upstreaming all of it, which needs the owners'
   agreement (their gaps lists say co-authoring scope "needs the owner").

Rough size: **3–6 engineer-months per app** for a CRDT or OT layer that holds
up, plus 1–2 months for the shared sync server, plus fidelity work that is
outside Grafito's control. This is a product of its own, not an integration.

## Phased plan

| Phase                                                                        | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Effort                      | Risks                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. New Office files on Collabora** (done 2026-12-10, UI only; no MCP tool) | Blank templates authored in-repo; create actions in the vault UI and MCP (`create_document` with a type); open in `OfficeEditor`; e2e test that a new file opens, saves and gets a version. Docs in `OFFICE.md`.                                                                                                                                                                                                                                                                                                                                   | 1–2 days                    | Low. Template files must be our own (no Microsoft templates). Hidden when `COLLABORA_URL` is empty, or offered with download-only.                                                                                                                                           |
| **2. Optional Craft editor for Collabora-less installs** (pilot, flag-gated) | Vendor pinned web release builds (checksums, licenses, attribution) under `/craft/<app>/`, served same-origin; a `CraftEditor` component speaking craft-web-host (`open` with vault bytes, `save` → server function → blob + ClamAV + `replaceFile` with `expectedKey`, `dirty` for the unsaved badge); a per-document edit lease so two people don't save over each other; read-only shares open in the existing previews instead; CSP for that route (`'wasm-unsafe-eval'`, `frame-ancestors 'self'`, WebGPU/WebGL in an iframe); e2e on Chrome. | 2–3 weeks                   | Alpha fidelity can silently damage files that came from Word/Excel: mitigate by never overwriting the original (versions already keep it) and by labeling the editor as beta. Heavy download. Upstream churn: pin releases, update deliberately. No read-only mode upstream. |
| **3. Gate: re-evaluate**                                                     | After the apps reach beta (their roadmaps put it 120–240 agent-hours away): check fidelity on our own corpus of real files, issue counts, and whether upstream starts co-authoring.                                                                                                                                                                                                                                                                                                                                                                | 1–2 days                    | —                                                                                                                                                                                                                                                                            |
| **4. Real-time collaboration on the Craft apps** (not recommended)           | Model sync (CRDT or OT), sync server container, presence, permissions, history mapping, for three apps.                                                                                                                                                                                                                                                                                                                                                                                                                                            | 12–20 engineer-months total | Very high: rewrites in moving upstream code, fork maintenance, fidelity still below Collabora, and it duplicates what Collabora already gives.                                                                                                                               |

## Recommendation

1. **Keep Collabora** as Grafito's Office editor and collaboration engine.
2. **Do phase 1 now**: "New document / spreadsheet / presentation" on top of
   Collabora answers question 1 completely, cheaply and with no new
   dependencies.
3. **Do not plan to replace Collabora** with WordCraft, DeckCraft or
   GridCraft. They have no collaboration, their formats are still alpha, and
   adding co-editing would be a larger project than Grafito's whole Office
   integration.
4. **Optionally run phase 2** later, behind a flag, as a single-user editor
   for the lite install without Collabora, and only after the phase 3 gate.
   The MIT/Apache license and the same-origin `postMessage` contract make
   that integration clean when the apps are ready.
