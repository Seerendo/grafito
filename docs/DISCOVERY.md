# Finding related files

## Searching a personal vault

Open **Ctrl+K** and keep the local tab selected. The default search shows names immediately and checks for exact passages when you pause. **Por tema** switches to words from indexed content. Try `dengue`, then `dengue in:Loja ext:pdf`. The filters narrow the visible results. Other eligible documents in the same personal vault may still help explain a match.

For example, one note says “dengue, Aedes y criaderos”. Another only says “inspección de criaderos de Aedes”. With these notes in the vault, a search for `dengue` can find both.

- **Contenido en común** shows words shared with the query or selected document.
- **Contexto relacionado** shows terms such as `aedes` and `criaderos` that connect the second document through a direct match. It does not mean the second document mentions dengue.

Open the network button on a result or select a personal document with **Detalles** visible. Leave **Incluir sugerencias** checked and turn on **Comparar contenido**. A dashed line is a suggestion. Its colour identifies the type of match when available. Explicit links take priority. Moving through the network never writes a link. Turn comparison off to return to filename and graph suggestions.

### Discoveries in the graph

Press **Ctrl+G**, enable **Descubrimientos** and select a document or search for its title. You can also start in **Red de relaciones → Comparar contenido → Ver en el grafo**. The personal graph shows suggestions for the selected document and unread research alerts. Toggle any of the four filters in 2D or 3D. Try **Entorno** to keep the immediate neighbours in view.

| Colour | Filter                   | What to check                                                                                                                                                           |
| ------ | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pink   | **Texto coincidente**    | The complete indexed texts match after normalizing whitespace. Formatting, images and unindexed pages can differ. Use **Buscar copias** to verify identical file bytes. |
| Purple | **Posible versión**      | Most of both texts overlaps. Compare the changes before inferring a version history. A shared template can produce this result.                                         |
| Blue   | **Coincidencia parcial** | Look for a reused section or an extract. A short extract can match much of one text and very little of the other.                                                       |
| Green  | **Contenido similar**    | Check the shared terms, passages or optional local semantic match.                                                                                                      |

Select a title to explore its neighbours. The arrow opens the document. Expand **Comparar fragmentos** when available to inspect both sources. A single line represents each pair. A saved link takes priority over a suggestion. Suggestions have their own count and leave **Camino**, **Huérfanas**, communities and saved links unchanged. Shared graphs and folder previews omit this layer.

The server checks up to 24 candidates for an unpinned document and returns up to 12 results. It counts distinct overlapping sequences of five words, ignoring accents and case. Both percentages use the same shared count divided by each text's sequence count. A partial match needs at least eight common sequences and either 20% coverage of one side or 30 common sequences. A possible version requires at least 65% coverage on both sides and no recorded direct derivation. Grafito never adds a version or derivation from a suggestion.

Above 49,152 indexed characters, Grafito compares three samples of 16,384 characters from the start, middle and end. A sampled overlap is labelled as such and can only establish partial overlap. Extraction limits and OCR errors can affect every category. This is a shortlist and can miss matches.

### Research alerts

Choose a personal reference document and press **Seguir investigación**. For example, follow a surveillance bulletin and upload a revised bulletin under a new name. When indexing finishes, open the research badge in the taskbar to see the pair in the graph. The check mark dismisses an alert. **Investigaciones seguidas** lists the references. Select one and press **Dejar de seguir** to remove its subscription and pending or unread alerts. Files and links stay intact. Transferring a document to another owner removes its private subscriptions and any alerts about it, including pending arrivals.

Following is optional and limited to 12 references per account. Only new document inserts after following enter the queue. An edit, index rebuild or older document cannot create a new arrival. Grafito checks the queue on opening the vault, while it is visible (normally every 30 seconds), after document changes and on manual refresh. It compares up to six arrivals for one reference per request. An offline user sees results after returning to Grafito. Alerts stay inside the app.

Apply migration `0107_discovery_watch.sql` with the usual `npm run db:migrate` when upgrading. The queue stores identifiers, arrival times, revisions and the match category. Access rules are checked again before display. An alert for an obsolete revision or a trashed document is discarded. The inbox shows up to 40 unread alerts and clears entries older than 90 days when checked.

### Opening a passage

In **Ctrl+K → Por tema**, try `notificacion centinela ext:pdf` with a PDF that mentions “centinela” on its cover and “Notificación centinela de Loja” on page 4. The later passage contains both words. The result shows one citation for the document, with **Pág. 4** and the original spelling. Select it or press Enter to open that page. A page number counts physical PDF pages, including blank ones. It may differ from a printed page number.

A citation quotes indexed text with condensed whitespace. For word matches it highlights the closest group of matching terms. For indirect results it quotes the supporting terms when available. A semantic result can show the beginning of a passage that uses different words. Check the surrounding text in the original. When Grafito knows the page, the initial highlight searches that page. Editing the find field searches the whole PDF. An **OCR** label indicates recognized text. The viewer opens the scanned page without a text highlight.

Older extracts still work. Without a page map, Grafito omits the page number and tries to locate the excerpt in the viewer. To add page numbers to previously indexed PDFs, rebuild the content index once using **Administración → Monitorización y logs → Indexación → Reindexar**. The app never guesses a page for notes, appended data or other unpaginated text.

### Following connections between passages

With **Comparar contenido** on, expand **Comparar fragmentos** under a neighbour. The two cards show the source and destination excerpts, physical PDF pages when available and any OCR labels. On a narrow screen the cards stack. Use **Abrir** on either card to open its passage. A connection inferred from meaning is labelled **Similitud semántica local**. Review both excerpts before treating a suggestion as a real link.

For example, a bulletin on page 4 and a field manual on page 3 both mention “notificación centinela”. The manual also covers the annual budget on page 1. Select **Seguir fragmento** on the manual card to centre the network on its surveillance passage. The first level now shows only documents with a matching passage. **Comparar todo el documento** includes the budget topic again. **Atrás** returns to the previous focus. Selecting a document node explores that document as a whole. The second level continues to show explicit links.

The browser identifies a passage with its document, indexed revision, indexing timestamp and window number. For a short unpaginated document the entire text is the window. The server resolves these identifiers in the signed-in owner's index and checks access again before returning citations. If a document was edited or reindexed, restart from the current document. Following a passage never stores an edge, changes a file or modifies folder recommendations.

### Combining filters and saving a space

Try `in:"Salud pública" ext:pdf,docx agua` in the local tab. The full-text engine receives only `agua`. The folder and extension apply to personal results, including passages where the title contains none of the words. The server checks up to 5,000 ranked candidates to find the first 40 indexed results in scope. Browser matches also include unsynced notes. A query with filters alone lists metadata matches. The folder filter matches a substring of the displayed path and ignores case and accents. Several folders may match.

Choose **Espacios inteligentes**, supply a name and press **Guardar y abrir**. Each account may keep 40 rules. The name, query and topic switch are private to that account and stored in the database. Treat terms and folder names as potentially sensitive. Save only what you want to keep. A space stores no copies, links or result list. Opening it runs the search again. While open, the results follow changes to the personal vault. Edit the rule using the pencil, or confirm removal with the bin icon. A stale tab cannot overwrite a newer edit. These rules never query other accounts or federated servers.

### Two levels and a timeline

In the network, **Dos niveles** groups the visible neighbours by matching terms or repeated title words. It follows their explicit local links, including outgoing wiki links and incoming manual links. A second level is limited to four per branch. Select a branch to explore further. The path above the diagram takes you back. The zoom buttons scale either view from 100% to 200%. Select the percentage to reset. Switching off suggestions removes inferred first hops.

In the details pane, **Evolución del documento** shows creation, saved versions, declared derivations, and the last edit of a currently linked item. The date of link creation is unknown. The existing version dialog remains responsible for comparing and restoring versions.

**Crear nota derivada** creates an editable note in the same folder. Duplicating a note also records the source. The source must already be synchronized or arrive in the same batch. The original and copy remain independent. The timeline shows up to 200 derivations. There is no attempt to infer earlier copies from their names. Moving a file to another owner breaks its private lineage. Trash hides an edge until restoration and permanent deletion removes it.

### Measuring filename searches

The metadata index is built in slices for large collections. A second pass builds lists of row positions for infrequent three-character substrings. Queries use the shortest complete list available and verify each candidate against the original criteria and ranking. Short or very common terms can still require a scan. There are ceilings of 100,000 keys and 12 million positions. During construction and at these limits a search can take longer.

```sh
node --max-old-space-size=4096 scripts/bench-file-search.ts 100000
node --max-old-space-size=4096 scripts/bench-file-search.ts 1000000
```

Each run times the same 30 selective name queries, half with extension filters, after five warm-ups. It checks identical results before and after constructing the postings. Build times are separate. The benchmark excludes browser rendering, synchronization, file reads, content search and inference.

One example run on Linux with Node.js 26.15.1 produced the following results. The titles contain a sequence number that identifies exactly one record. The heap reading includes synthetic documents and other live objects.

|     Files | Metadata and postings build | Scan median | Indexed median | Indexed p95 | JS heap after queries |
| --------: | --------------------------: | ----------: | -------------: | ----------: | --------------------: |
|   100,000 |                      0.96 s |     7.29 ms |        0.14 ms |     1.09 ms |                91 MiB |
| 1,000,000 |                      8.91 s |    61.55 ms |        1.60 ms |     2.44 ms |               723 MiB |

Use the commands above to measure your own machine. A common word can still match most rows. Building the index in short browser tasks spreads that work over a longer interval.

### What is compared

The server calculates TF-IDF cosine similarity in memory. It looks for at least two supporting words from a single strong direct match before suggesting an indirect one. Direct matches appear first. This is the default word-based heuristic. It may miss synonyms, short abbreviations, unusual terms and content past the sample. For an exact passage, use the default search.

- Enter 3 to 160 characters after removing filters. Punctuation, numbers alone, common filler words and words shorter than three characters are ignored. Case and accents are folded.
- The server starts with 500 recent indexed documents and adds the selected one when eligible. For larger vaults it also retrieves up to 1,024 document profiles by their word and vector buckets. Profiles use the first 12,000 characters and up to 96 frequent terms per document. The network returns up to 12 comparison results. Pairs of passages come first. Whole-document suggestions can fill the remaining slots unless a particular passage is selected.
- Topic queries also consider up to 1,024 candidate passages, including those from older indexed documents. Terms in common take priority over vector bucket matches. With the local encoder, an additional sample of up to 513 embedded passages joins the same candidate pool before the limit. Word overlap selects one passage for lexical ranking and cosine similarity selects one for semantic ranking. A document appears once. The UI flags sampling and ongoing indexing. The server returns up to 500 hits before local filters.
- Grafeno and document indexing must be available. Network comparisons also require the graph extension and graph access. Only the signed-in owner's current indexed revisions are eligible. The server checks file exclusions, classification and trash status on each request. Incoming shares, workspaces owned by others and federated instances are outside the comparison.
- Results contain document IDs and up to three matching terms per item. Topic queries can also return one short source excerpt per hit. Network comparisons can include a pair of citations. A suggestion without **Comparar fragmentos** has no verified passage pair. The server rechecks ownership, classification, extension rules and indexed revisions after ranking. It does not call an external language model.

### How passage pairs are chosen

The network samples up to 32 source windows evenly in reading order, including the first and last. Following a passage uses only the selected window. It probes the existing index with up to 768 distinct terms across these windows and the available vector buckets. Up to 1,024 candidate windows and eligible short documents enter the comparison. These limits and partial indexing can omit relevant matches.

A word-based pair needs at least two distinct shared terms within the same two windows. The app favours more distinctive terms and higher overlap. With the optional local encoder, a pair can also qualify by cosine similarity without shared words. The model compares full vectors, skips single-word headings and uses a minimum similarity of 0.91 with a higher threshold for a tightly clustered set. It adds at most eight such neighbours. The score is a ranking heuristic. Generic boilerplate can still be misleading.

The feature reuses migration `0106_discovery_passages.sql`, the same indexing job and its existing inference budget. It adds no new table or external service.

## Organizing one document

Select a personal document and open **Detalles**. Two actions are available according to your permissions.

- **Sugerir carpeta** uses your previous filing decisions as examples. From up to five close neighbours, a folder needs at least two examples and a unique lead. The server considers direct matches with two shared terms and optional semantic matches. It skips a destination that is already the current folder, outside the current classification level, missing, or shared through the folder or an ancestor. Check the path and examples. **Mover a esta carpeta** rechecks the suggestion and uses the normal move and conflict handling. A suggestion alone never moves anything or edits access labels.
- **Buscar copias** is for uploaded files. It compares full original bytes, including files with different names. It can open a matching copy and has no delete or merge action. An identical title, preview, text extract or semantic match does not establish equality.

The first action requires personal read and folder management permissions, Grafeno and indexed examples. The second requires personal read and download permissions and respects folder and extension restrictions. It can run without Grafeno. It checks up to 80 recent candidates with matching or unknown size. The comparison is limited to 32 MiB per file and a 128 MiB read budget. If a file is missing, the budget is exhausted or the candidate list is truncated, the result is marked partial. The result covers the selected file within these limits.

## Persistent index

Migration `0103` adds `discovery_profile` in PostgreSQL and PGlite. Each row belongs to one indexed document and records its revision, index timestamp, extractor/model version, normalized word counts and retrieval buckets. The optional encoder adds a 384-dimensional vector. Grafeno remains the full-text engine. The GIN index finds overlapping word or vector buckets, including matches outside the recent window. Sixteen groups of twelve pairwise component comparisons give approximate semantic candidates. Cosine scoring reranks their original vectors. The selection can miss relevant files, including older ones while the index is catching up.

The background job processes up to 48 outstanding documents per pass, revisiting earlier IDs when it reaches the end. Opening a search can fill in missing features. Replacing the content index entry invalidates its previous profile. Deleting it also clears the profile. For a full rebuild use **Administración → Monitorización y logs → Indexación → Reindexar**. If switching off embeddings, remove the overlay or unset the variable, restart every app replica and reindex to remove persisted vectors. Disabling the encoder alone stops using them. Protect the database and its backups like the document index, including when the original files are encrypted.

Migrations `0104` and `0105` add personal lineage and smart spaces. Migration `0106_discovery_passages.sql` adds a nullable `doc_index.page_map` and a per-owner `discovery_passage` table. A passage records a position and length in the existing body, an optional physical page, an OCR flag, retrieval buckets and an optional vector. Replacing or deleting a profile invalidates its passages through the foreign key. The index stores neither a second body nor a history of topic queries.

Each pass splits up to eight eligible bodies per owner. Unpaginated text up to 384 UTF-16 units uses its document profile directly. Longer text and paginated PDFs use windows of up to 384 units within one page. The splitter prefers paragraph and sentence breaks. Hard cuts overlap by up to 48 units. The existing one-million-unit extraction limit still applies. Beyond 4,096 windows, the index samples evenly, retaining the beginning and end. Very large files and early searches while the background job catches up can have incomplete results.

Apply all migrations before starting this revision. Older releases can refuse a newer schema. Test upgrades with a backup of the previous database, and restore that backup if rolling back.

## Optional semantic matches

**Por tema** and **Comparar contenido** can also search by meaning. For example, try `atención médica a niños` with a document about a `consulta pediátrica`. The default deployment keeps the word-based mode. To add the multilingual encoder, run the following command from the source checkout.

```sh
docker compose -f docker-compose.yml -f docker-compose.embeddings.yml up -d --build
```

For **both** semantic matches and OCR, keep both overlays on subsequent deployments.

```sh
docker compose -f docker-compose.yml -f docker-compose.ocr.yml -f docker-compose.embeddings.yml up -d --build
```

The optional image downloads the quantized [multilingual E5 small model and tokenizer](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78) during build, with a pinned revision and SHA-256 checks. No model files are stored in Git. At runtime the encoder has a read-only filesystem, a private internal network shared only with the app, no published port and no database credentials. ONNX Runtime can send usage data to its makers: the worker turns that off before loading it. Keep it private. Its HTTP endpoint is for the app alone.

A semantic request sends the query and bounded sections of eligible indexed texts to that local process. This can include sensitive text, including OCR output. The worker processes at most 16 texts per batch. Document profiles and passages share a budget of 96 new vectors per request, plus the query. The worker reads up to 128 tokens per input. A document profile uses a prefix of up to 768 characters. Passage encoding starts at both ends of the document. Ready vectors do not consume this budget. The index keeps document and passage vectors. Query vectors expire at the end of the request. The server checks eligibility again after inference. A cold request can take longer.

The encoder averages unpadded token states and normalizes 384-dimensional vectors. Cosine similarity adds up to eight suggestions labelled **Similitud semántica local** after direct word matches. These are estimates. The model can miss a relevant passage or match an unrelated one. The UI reports the number of documents compared, or falls back to word matches if the encoder is unavailable. To stop it, run `docker compose -f docker-compose.yml -f docker-compose.embeddings.yml stop embeddings` and recreate the app without the embeddings overlay.

### Native development and verification

From the project root, use a separate working directory for model files and dependencies. The worker listens on loopback by default. Set `GRAFITO_EMBEDDINGS=local` for the Grafito server only after starting it. Other custom URLs are ignored. The Compose overlay sets `sidecar` itself.

```sh
root="$PWD"
mkdir -p "$HOME/.cache/grafito-encoder"
cd "$HOME/.cache/grafito-encoder"
python3.14 -m venv venv
venv/bin/python -m pip install --only-binary=:all: -r "$root/docker/embeddings/requirements.txt"
venv/bin/python -I "$root/docker/embeddings/weights.py"
venv/bin/python -I -B "$root/docker/embeddings/worker.py"
```

From a second terminal at the project root, run the following command with the worker active. Omit `GRAFITO_TEST_EMBEDDINGS=1` to run the model-independent checks alone.

```sh
GRAFITO_TEST_EMBEDDINGS=1 node --test tests/server/embeddings.test.ts tests/server/passages.test.ts tests/server/topics.test.ts tests/server/organize.test.ts
```

## Optional OCR for images and scanned PDFs

OCR is off by default. Enable it only if it is appropriate for this installation to index text visible in images. Like other extracted text, recognized words are stored in the existing database and Grafeno index. They can appear in ordinary search snippets and other authorized reads, including for people who have access to a shared document. An encrypted original does not make its search index encrypted. Check the original before relying on recognized text.

From a source checkout with the normal Compose configuration, build and run the app with the extra configuration file.

```sh
docker compose -f docker-compose.yml -f docker-compose.ocr.yml up -d --build
```

Use both files on later deployments that should keep OCR enabled. The overlay installs the tools in the application image and defaults to Spanish and English. Set `GRAFITO_OCR=spa` or `GRAFITO_OCR=eng` in `.env` for one language. For a Linux installation without Docker, install `tesseract-ocr`, the corresponding language packs, `poppler-utils` and `util-linux`. The app expects `tesseract`, `pdftoppm` and `prlimit` in `/usr/bin`. Set `GRAFITO_OCR=spa+eng` in the server environment and restart the app.

**After enabling OCR or changing languages**, go to **Administración → Monitorización y logs → Indexación → Reindexar**. Wait for the pass to finish. Newly uploaded files are handled in the background. Searching, opening a file and pressing Space never start an OCR job.

**To disable OCR**, rebuild with the base Compose file alone (`docker compose -f docker-compose.yml up -d --build`), or remove `GRAFITO_OCR` and restart a native server. **Reindex again** to remove previously recognized text from the live indexes. Changing the setting alone leaves old entries searchable. Backups retain their own copies.

Recognition runs locally on the application server. The original files stay unchanged.

- PNG and JPEG files, and the first three pages of a PDF only when normal extraction yields no text. Mixed PDFs keep their existing text layer. A scan has no selectable text to highlight in the PDF viewer.
- At most 12 MiB per OCR input and a 14-second recognition budget per file. Each helper runs with one OpenMP thread, a 512 MiB address-space limit and a 10-second CPU limit. Slow scans can yield partial results.
- If a file cannot be read, the tools or language packs are missing, or a limit is reached, the file may remain searchable only by name. File exclusions, classification and the document source still apply.

### Verification

Run the topic and access tests from a checkout with dependencies installed. The basic OCR checks work without the optional binaries.

```sh
node --test tests/domain/vault/topics.test.ts tests/domain/vault/passages.test.ts tests/server/topics.test.ts tests/server/passages.test.ts tests/server/ocr.test.ts
node --test tests/domain/vault/discovery.test.ts tests/server/discovery-watch.test.ts
```

To exercise the full path, install both language packs and the native tools and point `GRAFENO_BIN` to the executable used by the graph tests.

```sh
GRAFENO_BIN=/usr/local/bin/grafeno GRAFITO_TEST_OCR=1 node --test tests/server/ocr.test.ts
```

The test starts an in-memory engine on loopback, generates PNG and JPEG images, a mixed PDF and a four-page image-only PDF, checks search and comparison, then disables OCR, reindexes and verifies the original bytes.

The Chromium suite in `tests/e2e/discovery.e2e.mjs` includes a four-page PDF with a partial match on the cover, an empty page and a full match on the final page. It verifies the citation, opens it and checks the destination and find field. It also follows a passage to another PDF, switches between a single topic and the full document, returns along the path and opens the cited page. Follow the test file header to run it against an isolated stack. Set `GRAFITO_TEST_EMBEDDINGS=1` in the test runner with the local model active on the app server to exercise a pair of paraphrases from the details pane.

Run `node --test tests/e2e/discovery-alerts.e2e.mjs` against the same isolated stack with the optional encoder off. It checks the four graph filters, independent link counts, the 3D layout when WebGL2 is available, subscriptions across reloads, arrival of a revised file, dismissal and unfollowing.
