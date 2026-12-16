# 1. How Grafito will encrypt files

Status: accepted as the base, 2026-12-16. **Not in use:** files are still stored as they are. The
code is in `src/server/file-crypto/`, and nothing in the app calls it yet.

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
- **Nothing missing:** the sizes of all the parts are authenticated with the file's key. A part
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

## Before using it

1. The master key in the encrypted copies, and a restore that proves it. Today
   `grafito-backup` copies only `GRAFITO_ENCRYPTION_KEY` and `BETTER_AUTH_SECRET`.
2. The administrator has the recovery code outside the server, and has typed it back.
3. A table with, for each storage key: format, sealed file key, sizes of the parts, SHA-256 of the
   contents and state.
4. `blobs.ts` as the only door, for the app and for `mail-sync`: sizes, `ETag` and `Range` of the
   original. Part numbers must have no gaps. `file_blob` in Postgres included.
5. A version that reads both formats, published before the first file is encrypted. After that there
   is no going back to an older one.
6. The internal signature depends on the storage key (`signature.ts`), so encrypting what already
   exists must keep it.
