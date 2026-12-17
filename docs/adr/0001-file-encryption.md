# 1. How Grafito will encrypt files

Status: accepted, 2026-12-16. Off until an administrator turns it on (docs/OPERATIONS.md), and then
for new files; the ones from before are encrypted when asked. The cryptography is in `src/server/file-crypto/`; `src/server/blobs.ts` is the only
door to the storage and `src/server/file-encryption.ts` holds the setting and the keys.

## What it is for

Reading the storage, its disk or a plain copy of its files must not be enough to read the
documents. It does not protect from whoever controls the running app, or has both the storage and
the master key. Notes, extracted text and the graph stay readable in the database, because
searching needs them: encrypt the server's disk for those.

## Alternatives

| Option                        | Why or why not                                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Only the disk, or MinIO's own | Nothing to change here, but whoever reaches MinIO still reads the files, and it ties Grafito to one storage |
| **In Grafito, file by file**  | Chosen. The same with any S3 storage and with Postgres. Search, Office, antivirus and MCP keep working      |
| End to end                    | The server could not search, preview, scan or edit. Perhaps one day as an optional vault                    |
| A separate service            | The app needs the contents anyway: one more thing to run, with nothing gained                               |

## Format

- [Tink's AES256-GCM-HKDF streaming](https://developers.google.com/tink/streaming-aead/aes_gcm_hkdf_streaming),
  with encrypted segments of 64 KiB, over `node:crypto`. There is no official Tink for Node, so
  every byte is compared with the official library, in both directions
  (`tests/server/file-crypto/vectors.py`).
- **Each part of an upload is a complete Tink stream.** Grafito receives files in parts that may
  come at once, out of order or twice. In a single stream for the whole file, sending a part again
  with other contents would repeat a nonce, which breaks AES-GCM. Here each attempt has its own
  random salt.
- **Bound to its place:** each part authenticates the format, the file's storage key and its
  number. The storage key does not change when a document is moved, renamed or shared.
- **Nothing missing:** the sizes of all the parts, and the SHA-256 of the original contents, are
  authenticated with the file's key. A part
  removed, added, repeated or taken from another file does not open.
- A range reads only the segments it touches and the part's header. Nothing is handed over before
  its segment is checked. A read that fails half way has already handed over what came before, all
  of it checked: the response must be cut, never finished as if complete.

`age` was the fallback. It was not needed, and it has no data of its own to bind a file to its place.

## Keys

- A random key of 256 bits per file. A saved version is a new file, so it has its own.
- It is stored only sealed (AES-256-GCM) with the installation's **master key**, different from
  `GRAFITO_ENCRYPTION_KEY`. One per installation: one per workspace would complicate sharing and
  moving without protecting from anything above.
- The master key lives in a file, as a **recovery code** with a checksum that can be kept on paper.
  Several processes starting at once agree on one. A damaged file is an error, never a reason to
  create another.
- Rotating adds a key and seals the file keys again, without touching the files. If a master key
  leaked, that is not enough: the files have to be encrypted again.
- `KeyProvider` is the two calls another provider (OpenBao, a KMS) would implement.
- Without the key, files are neither stored nor opened. There is no plain way out.

## Measured

| What                              | Development PC | Server    |
| --------------------------------- | -------------- | --------- |
| Encrypting, one thread, in memory | 815 MB/s       | 1527 MB/s |
| Opening                           | 582 MB/s       | 2106 MB/s |
| A range of 64 KB, in memory       | 0.19 ms        | 0.06 ms   |
| Added size                        | 0.025 %        | 0.025 %   |

Against MinIO, three parts of different sizes, at once and one of them twice, came back identical.

## In use

- `blob_crypto` has a row for each encrypted file: where its bytes are, the sealed key, the sizes of
  its parts and the SHA-256. A storage key without a row is a plain file, read as always.
- Each write goes to a new object, and changing the row is what replaces the file. Until then the
  previous one stays whole; afterwards its object is deleted, and asked for again if the storage
  does not answer. The storage key never changes, so signatures, versions and links hold.
- A finished upload is read back whole before any document names it.
- Sizes, `Range` and `ETag` are those of the original. Damage in the first piece is an error before
  anything is answered; further in, the response is cut.
- Deleting a file deletes its key at once, so a copy of its bytes left behind cannot be opened. The
  backups of the database keep it until they expire.
- The setting lives in the database and names the master key. No variable turns it off.

## Files from before

An administrator asks for it apart (`blob-migration.ts`). One file at a time, resting as long as it
took:

1. The new location is written down as something to delete, so a cut leaves nothing behind.
2. The plain object is read and encrypted in parts of 8 MB, then read back whole and its SHA-256
   compared.
3. One statement adds the `blob_crypto` row and schedules the original's deletion for 7 days later,
   unless the file was deleted meanwhile. The storage key does not change, so signatures hold.
4. When its time comes, the original is deleted only if the encrypted file opens. A database
   restored from before still names the original, which then stays.

There is no state to resume from: a file without a row in `blob_crypto` is a file to do.
`blob_migration_failure` only spaces out the attempts of the ones that failed.

## Not yet

- Rotating the master key: the code adds a key and reads with the old ones, but nothing seals the
  file keys again.
