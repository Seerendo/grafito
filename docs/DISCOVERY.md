# Finding related files

## Searching a personal vault

Open **Ctrl+K** and keep the local tab selected. The default search shows names immediately and checks for exact passages when you pause. **Por tema** switches to words from indexed content. Try `dengue`, then `dengue in:Loja ext:pdf`. The filters narrow the visible results. Other eligible documents in the same personal vault may still help explain a match.

For example, one note says “dengue, Aedes y criaderos”. Another only says “inspección de criaderos de Aedes”. With these notes in the vault, a search for `dengue` can find both.

- **Contenido en común** shows words shared with the query or selected document.
- **Contexto relacionado** shows terms such as `aedes` and `criaderos` that connect the second document through a direct match. It does not mean the second document mentions dengue.

Open the network button on a result or select a personal document with **Detalles** visible. Leave **Incluir sugerencias** checked and turn on **Comparar contenido**. A dotted line is a suggestion. Explicit links take priority. Moving through the network never writes a link. Turn comparison off to return to filename and graph suggestions.

### What is compared

The server calculates TF-IDF cosine similarity in memory. It looks for at least two supporting words from a single strong direct match before suggesting an indirect one. Direct matches appear first. This is a word-based heuristic. It may miss synonyms, short abbreviations, unusual terms and content past the sample. For an exact passage, use the default search.

- Enter 3 to 160 characters after removing filters. Punctuation, numbers alone, common filler words and words shorter than three characters are ignored. Case and accents are folded.
- The server considers up to 500 recently updated, successfully indexed documents, including the selected document if eligible. The UI indicates when the sample was capped. It uses up to 12,000 characters and 96 frequent terms per document. A network comparison returns up to 12 matches.
- Grafeno and document indexing must be available. Network comparisons also require the graph extension and graph access. Only the signed-in owner's current indexed revisions are eligible. The server checks file exclusions, classification and trash status on each request. Incoming shares, workspaces owned by others and federated instances are outside the comparison.
- Results contain document IDs and up to three matching terms per item. The server reuses up to 2,500 term lists in process memory, keyed by owner, document, revision and indexing time. It adds no new database table and calls no external language model.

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
node --test tests/domain/vault/topics.test.ts tests/server/topics.test.ts tests/server/ocr.test.ts
```

To exercise the full path, install both language packs and the native tools and point `GRAFENO_BIN` to the executable used by the graph tests.

```sh
GRAFENO_BIN=/usr/local/bin/grafeno GRAFITO_TEST_OCR=1 node --test tests/server/ocr.test.ts
```

The test starts an in-memory engine on loopback, generates PNG and JPEG images, a mixed PDF and a four-page image-only PDF, checks search and comparison, then disables OCR, reindexes and verifies the original bytes.
