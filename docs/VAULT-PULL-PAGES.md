# Paginated vault downloads

The browser sends a keyset cursor for documents and folders
to `pullVault`, with the same `since` throughout. Each table returns up to
512 rows and targets 2 MiB of JSON per page; a larger single row can travel
alone up to 8 MiB, otherwise the pull fails rather than truncating it.
The server uses an ordered, byte-budgeted candidate query, and checks the
serialized JSON size before returning. The browser collects all pages before
applying changes or pushing; it retains the first observed revision and the
existing 30-second settle mark. A write made behind a cursor is therefore
picked up on a later pull, without holding a database transaction between
requests. An interrupted pull is retried from the old mark. This bounds each
response, not total browser memory; a fresh browser still needs the whole
vault. Requests without the optional cursor retain legacy full-pull behavior.

## Verification

The server-function tests compare full and paged results, cover tombstones and
concurrent changes, and exercise 35,010 synthetic documents and 8,861 folders in an opt-in stress test (only the disposable bulk seed omits discovery and full-text indexing; the primary and revision indexes stay intact):

`VAULT_PULL_SCALE=1 node --experimental-strip-types --test tests/server/vault-pull-pages.test.ts`

Browser tests in large-copy.e2e.mjs also check that rebuilding a broken cache uses
multiple responses; run these with the full browser and PostgreSQL stack.
