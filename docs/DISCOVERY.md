# Finding related files

## Searching a personal vault

Open **Ctrl+K** and keep the local tab selected. The default search shows names immediately and checks for exact passages when you pause. **Por tema** switches to words from indexed content. Try `dengue`, then `dengue in:Loja ext:pdf`. The filters narrow the visible results. Other eligible documents in the same personal vault may still help explain a match.

For example, one note says “dengue, Aedes y criaderos”. Another only says “inspección de criaderos de Aedes”. With these notes in the vault, a search for `dengue` can find both.

- **Contenido en común** shows words shared with the query or selected document.
- **Contexto relacionado** shows terms such as `aedes` and `criaderos` that connect the second document through a direct match. It does not mean the second document mentions dengue.

Open the network button on a result or select a personal document with **Detalles** visible. Leave **Incluir sugerencias** checked and turn on **Comparar contenido**. A dotted line is a suggestion. Explicit links take priority. Moving through the network never writes a link. Turn comparison off to return to filename and graph suggestions.

### What is compared

The server calculates TF-IDF cosine similarity in memory. It looks for at least two supporting words from a single strong direct match before suggesting an indirect one. Direct matches appear first. This is the default word-based heuristic. It may miss synonyms, short abbreviations, unusual terms and content past the sample. For an exact passage, use the default search.

- Enter 3 to 160 characters after removing filters. Punctuation, numbers alone, common filler words and words shorter than three characters are ignored. Case and accents are folded.
- The server considers up to 500 recently updated, successfully indexed documents, including the selected document if eligible. The UI indicates when the sample was capped. It uses up to 12,000 characters and 96 frequent terms per document. A network comparison returns up to 12 matches.
- Grafeno and document indexing must be available. Network comparisons also require the graph extension and graph access. Only the signed-in owner's current indexed revisions are eligible. The server checks file exclusions, classification and trash status on each request. Incoming shares, workspaces owned by others and federated instances are outside the comparison.
- Results contain document IDs and up to three matching terms per item. The server reuses up to 2,500 term lists in process memory, keyed by owner, document, revision and indexing time. It adds no new database table and calls no external language model.

## Organizing one document

Select a personal document and open **Detalles**. Two actions are available according to your permissions.

- **Sugerir carpeta** uses your previous filing decisions as examples. From up to five close neighbours, a folder needs at least two examples and a unique lead. The server considers direct matches with two shared terms and optional semantic matches. It skips a destination that is already the current folder, outside the current classification level, missing, or shared through the folder or an ancestor. Check the path and examples. **Mover a esta carpeta** rechecks the suggestion and uses the normal move and conflict handling. A suggestion alone never moves anything or edits access labels.
- **Buscar copias** is for uploaded files. It compares full original bytes, including files with different names. It can open a matching copy and has no delete or merge action. An identical title, preview, text extract or semantic match does not establish equality.

The first action requires personal read and folder management permissions, Grafeno and indexed examples. The second requires personal read and download permissions and respects folder and extension restrictions. It can run without Grafeno. It checks up to 80 recent candidates with matching or unknown size. The comparison is limited to 32 MiB per file and a 128 MiB read budget. If a file is missing, the budget is exhausted or the candidate list is truncated, the result is marked partial. The result covers the selected file within these limits.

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

A semantic request sends the query and bounded prefixes of eligible indexed texts to that local process. This can include sensitive text, including OCR output. The worker processes at most 16 texts per batch. The app uses up to 96 documents from the current eligible sample, up to 768 characters and 128 tokens per passage. The server keeps up to 2,500 vectors in memory by owner, document and revision. It checks the eligible revisions again after inference. A cold request can take longer. No reindex is required to enable or disable embeddings.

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
GRAFITO_TEST_EMBEDDINGS=1 node --test tests/server/embeddings.test.ts tests/server/topics.test.ts tests/server/organize.test.ts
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
node --test tests/domain/vault/topics.test.ts tests/server/topics.test.ts tests/server/ocr.test.ts
```

To exercise the full path, install both language packs and the native tools and point `GRAFENO_BIN` to the executable used by the graph tests.

```sh
GRAFENO_BIN=/usr/local/bin/grafeno GRAFITO_TEST_OCR=1 node --test tests/server/ocr.test.ts
```

The test starts an in-memory engine on loopback, generates PNG and JPEG images, a mixed PDF and a four-page image-only PDF, checks search and comparison, then disables OCR, reindexes and verifies the original bytes.
