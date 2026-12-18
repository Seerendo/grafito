import { createHash, randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import { attempt, eraseBlob, retryDeletions } from "./blob-deletions.ts";
import {
  abortRaw,
  eraseRaw,
  finishRaw,
  getRaw,
  partRaw,
  putRaw,
  readRaw,
  sizeRaw,
  startRaw,
} from "./blob-store.ts";
import {
  FORMAT,
  type Manifest,
  openRange,
  plainSize,
  sealPart,
  type SealedManifest,
  storedSize,
  uploadContext,
} from "./file-crypto/file-format.ts";
import {
  type KeyProvider,
  newFileKey,
  unwrapFileKey,
  wrapFileKey,
} from "./file-crypto/file-keys.ts";
import { DamagedFile } from "./file-crypto/tink-stream.ts";
import { readingKeys, writingKeys } from "./file-encryption.ts";
import { objectStorageEnv } from "./platform.ts";

/**
 * The only door to the bytes of files, for the app and for mail-sync. Once encryption is on
 * (file-encryption.ts) everything new is stored encrypted, and both kinds are read the same way:
 * sizes, ranges and bytes are always those of the original.
 */

/** Part size; S3 requires at least five MiB except for the final part. */
export const PART_SIZE = 8 * 1024 * 1024;

/** Default per-file limit: GRAFITO_MAX_UPLOAD_MB, or 100 MB with S3 and 20 MB with Postgres. */
export function defaultUploadBytes(): number {
  const configured = Number(process.env.GRAFITO_MAX_UPLOAD_MB);
  const megabytes =
    Number.isFinite(configured) && configured > 0 ? configured : objectStorageEnv() ? 100 : 20;
  return Math.floor(megabytes * 1024 * 1024);
}

/** The administrator's per-file limit in app_setting, read at most every few seconds. */
const UPLOAD_LIMIT_KEY = "max_upload_bytes";
let limitCache: { at: number; bytes: number | null } | null = null;

/** The limit set in the administration panel, or null for the default. */
export async function configuredUploadBytes(sql: Sql): Promise<number | null> {
  if (limitCache && Date.now() - limitCache.at < 10_000) return limitCache.bytes;
  const rows = await sql<{ value: string }>`
    select value from app_setting where key = ${UPLOAD_LIMIT_KEY}
  `;
  const bytes = Number(rows[0]?.value);
  limitCache = { at: Date.now(), bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : null };
  return limitCache.bytes;
}

export async function setConfiguredUploadBytes(sql: Sql, bytes: number | null): Promise<void> {
  if (bytes === null) await sql`delete from app_setting where key = ${UPLOAD_LIMIT_KEY}`;
  else
    await sql`
      insert into app_setting (key, value) values (${UPLOAD_LIMIT_KEY}, ${String(bytes)})
      on conflict (key) do update set value = excluded.value
    `;
  limitCache = null;
}

/** Per-file limit: the administrator's, or the default. */
export async function maxUploadBytes(sql: Sql): Promise<number> {
  return (await configuredUploadBytes(sql)) ?? defaultUploadBytes();
}

export function blobBackend(): "s3" | "postgres" {
  return objectStorageEnv() ? "s3" : "postgres";
}

/**
 * A new place for each encrypted object, so replacing a file is the change of one row: until
 * then the previous one stays whole. It keeps the prefix of the storage key.
 */
function newLocation(key: string): string {
  return `${key}.${randomBytes(8).toString("hex")}`;
}

type Sealed = {
  location: string;
  sealed_key: string;
  parts: string;
  size: unknown;
  sha256: string;
};

async function sealedRow(sql: Sql, key: string): Promise<Sealed | null> {
  const rows = await sql<Sealed>`
    select location, sealed_key, parts, size, sha256 from blob_crypto where storage_key = ${key}
  `;
  return rows[0] ?? null;
}

/** Point the storage key at an object that is already stored, and drop what it had before. */
async function publish(
  sql: Sql,
  keys: KeyProvider,
  fileKey: Uint8Array,
  manifest: SealedManifest,
  location: string,
): Promise<void> {
  const key = manifest.storageKey;
  const sealed = await wrapFileKey(keys, fileKey, manifest);
  const old = await sql<{ key: string }>`
    with old as (select location from blob_crypto where storage_key = ${key}),
    saved as (
      insert into blob_crypto (storage_key, location, format, sealed_key, parts, size, sha256)
      values (${key}, ${location}, ${FORMAT}, ${sealed}, ${JSON.stringify(manifest.parts)},
        ${plainSize(manifest)}, ${manifest.sha256})
      on conflict (storage_key) do update set location = excluded.location, format = excluded.format,
        sealed_key = excluded.sealed_key, parts = excluded.parts, size = excluded.size,
        sha256 = excluded.sha256, created_at = now()
    )
    insert into blob_deletion (key) select location from old
    on conflict (key) do update set requested_at = now(), next_at = now(), attempts = 0, done_at = null
    returning key
  `;
  for (const row of old) await attempt(sql, row.key, (item) => eraseRaw(sql, item));
  // Replacing a file from before encryption was turned on. If the storage does not say whether
  // there is one, its deletion is tried again later.
  if (!old.length && (await sizeRaw(sql, key).catch(() => 0)) !== null)
    await eraseBlob(sql, key, (item) => eraseRaw(sql, item));
}

/** Drop what was stored for a write that failed, unless it got as far as being published. */
async function discard(sql: Sql, location: string): Promise<void> {
  const live = await sql`select 1 from blob_crypto where location = ${location}`.catch(() => null);
  if (!live || live.length) return;
  await eraseBlob(sql, location, (item) => eraseRaw(sql, item)).catch(() => undefined);
}

/** Start an upload and return its multipart identifier. */
export async function startUpload(sql: Sql, key: string, mime: string): Promise<string> {
  const keys = await writingKeys(sql);
  if (!keys) return startRaw(sql, key, mime);
  const location = newLocation(key);
  const uploadId = await startRaw(sql, location, "application/octet-stream");
  const fileKey = newFileKey();
  const sealed = await keys.wrap(fileKey, uploadContext(key));
  fileKey.fill(0);
  await sql`
    insert into blob_upload (storage_key, upload_id, location, sealed_key)
    values (${key}, ${uploadId}, ${location}, ${sealed})
  `;
  return uploadId;
}

type Upload = { location: string; sealed_key: string };

/** Null for an upload that started before encryption was turned on: it ends as it began. */
async function uploadRow(sql: Sql, key: string, uploadId: string): Promise<Upload | null> {
  const rows = await sql<Upload>`
    select location, sealed_key from blob_upload where storage_key = ${key} and upload_id = ${uploadId}
  `;
  return rows[0] ?? null;
}

const bare = (etag: string) => etag.replaceAll('"', "");

/** Upload a one-based part and return its ETag, empty for Postgres. */
export async function uploadPart(
  sql: Sql,
  key: string,
  uploadId: string,
  part: number,
  bytes: Uint8Array,
): Promise<string> {
  const upload = await uploadRow(sql, key, uploadId);
  if (!upload) return partRaw(sql, key, uploadId, part, bytes);
  const { fileKey } = await readingKeys().unwrap(upload.sealed_key, uploadContext(key));
  const sealed = sealPart(fileKey, key, part - 1, bytes);
  fileKey.fill(0);
  const etag = await partRaw(sql, upload.location, uploadId, part, sealed);
  // A part sent again has another ETag, because each time it is encrypted differently.
  await sql`
    insert into blob_upload_part (storage_key, upload_id, part, etag, size)
    values (${key}, ${uploadId}, ${part}, ${bare(etag)}, ${bytes.byteLength})
    on conflict (storage_key, upload_id, part, etag) do update set size = excluded.size
  `;
  return etag;
}

/** Finish upload and return final size. */
export async function finishUpload(
  sql: Sql,
  key: string,
  uploadId: string,
  parts: { part: number; etag: string }[],
): Promise<number> {
  const upload = await uploadRow(sql, key, uploadId);
  if (!upload) return finishRaw(sql, key, uploadId, parts);
  const keys = await writingKeys(sql);
  if (!keys) throw new Error("Cifrado de archivos: falta la configuración.");
  const rows = await sql<{ part: number; etag: string; size: unknown }>`
    select part, etag, size from blob_upload_part where storage_key = ${key} and upload_id = ${uploadId}
  `;
  const sizes = new Map(rows.map((row) => [`${row.part}:${row.etag}`, Number(row.size)]));
  const ordered = [...parts].sort((a, b) => a.part - b.part);
  const manifest: Manifest = {
    storageKey: key,
    parts: ordered.map((item, index) => {
      const size = sizes.get(`${item.part}:${bare(item.etag)}`);
      if (item.part !== index + 1 || size === undefined)
        throw new Error("Almacenamiento de archivos: falta una parte de la subida.");
      return size;
    }),
  };
  const stored = await finishRaw(sql, upload.location, uploadId, ordered);
  const { fileKey } = await readingKeys().unwrap(upload.sealed_key, uploadContext(key));
  try {
    if (stored !== storedSize(manifest)) throw new DamagedFile();
    // Read back whole before any document names it.
    const hash = createHash("sha256");
    const read = (from: number, to: number) => readRaw(sql, upload.location, from, to);
    for await (const piece of openRange(fileKey, manifest, read)) hash.update(piece);
    await publish(sql, keys, fileKey, { ...manifest, sha256: hash.digest("hex") }, upload.location);
  } catch (error) {
    await discard(sql, upload.location);
    throw error;
  } finally {
    fileKey.fill(0);
  }
  await sql`delete from blob_upload where storage_key = ${key} and upload_id = ${uploadId}`;
  return plainSize(manifest);
}

/** Abort an incomplete upload. */
export async function abortUpload(sql: Sql, key: string, uploadId: string): Promise<void> {
  const upload = await uploadRow(sql, key, uploadId);
  await abortRaw(sql, upload?.location ?? key, uploadId);
  if (upload)
    await sql`delete from blob_upload where storage_key = ${key} and upload_id = ${uploadId}`;
}

/** Store bytes at once for small files and legacy migration. */
export async function putBlob(
  sql: Sql,
  key: string,
  bytes: Uint8Array,
  mime: string,
): Promise<void> {
  const keys = await writingKeys(sql);
  if (!keys) return putRaw(sql, key, bytes, mime);
  const fileKey = newFileKey();
  const parts: number[] = [];
  const sealed: Buffer[] = [];
  for (let at = 0; at === 0 || at < bytes.byteLength; at += PART_SIZE) {
    const piece = bytes.subarray(at, at + PART_SIZE);
    sealed.push(sealPart(fileKey, key, parts.length, piece));
    parts.push(piece.byteLength);
  }
  const location = newLocation(key);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  try {
    await putRaw(sql, location, Buffer.concat(sealed), "application/octet-stream");
    await publish(sql, keys, fileKey, { storageKey: key, parts, sha256 }, location);
  } catch (error) {
    await discard(sql, location);
    throw error;
  } finally {
    fileKey.fill(0);
  }
}

/** What an HTTP Range asks of a file: null for all of it, "none" when nothing is in reach. */
function wanted(range: string | null | undefined, size: number): [number, number] | "none" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range?.trim() ?? "");
  // Several ranges at once, or anything odd: the whole file, as HTTP allows.
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const last = Math.min(Number(match[2]), size);
    return last ? [size - last, size] : "none";
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) + 1 : size;
  if (match[2] && end <= start) return null;
  return start >= size ? "none" : [start, Math.min(end, size)];
}

/** The first piece is checked before anything is answered; a later failure cuts the body. */
async function streamOf(source: AsyncGenerator<Uint8Array>): Promise<ReadableStream<Uint8Array>> {
  let next = await source.next();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (next.done) return controller.close();
        controller.enqueue(next.value);
        next = await source.next();
        if (next.done) controller.close();
      },
      async cancel() {
        await source.return(undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

/** Read a file, whole or the part a Range asks for (PDF and video). */
export async function getBlob(
  sql: Sql,
  key: string,
  range?: string | null,
): Promise<{
  body: ReadableStream<Uint8Array> | Uint8Array;
  status: number;
  headers: Record<string, string>;
} | null> {
  const row = await sealedRow(sql, key);
  if (!row) return getRaw(sql, key, range);
  const manifest = {
    storageKey: key,
    parts: JSON.parse(row.parts) as number[],
    sha256: row.sha256,
  };
  const { fileKey } = await unwrapFileKey(readingKeys(), row.sealed_key, manifest);
  const size = plainSize(manifest);
  const headers: Record<string, string> = {
    "accept-ranges": "bytes",
    etag: `"${row.sha256.slice(0, 32)}"`,
  };
  const asked = wanted(range, size);
  if (asked === "none")
    return {
      body: new Uint8Array(),
      status: 416,
      headers: { ...headers, "content-range": `bytes */${size}`, "content-length": "0" },
    };
  const [start, end] = asked ?? [0, size];
  const body = await streamOf(
    openRange(fileKey, manifest, (from, to) => readRaw(sql, row.location, from, to), start, end),
  );
  return {
    body,
    status: asked ? 206 : 200,
    headers: {
      ...headers,
      "content-length": String(end - start),
      ...(asked ? { "content-range": `bytes ${start}-${end - 1}/${size}` } : {}),
    },
  };
}

/** Read the entire file into memory for MCP tools or text extraction. */
export async function readBlob(sql: Sql, key: string): Promise<Uint8Array | null> {
  const blob = await getBlob(sql, key);
  if (!blob) return null;
  if (blob.body instanceof Uint8Array) return blob.body;
  return new Uint8Array(await new Response(blob.body).arrayBuffer());
}

/** Size of the original, or null when absent. */
export async function blobSize(sql: Sql, key: string): Promise<number | null> {
  const row = await sealedRow(sql, key);
  return row ? Number(row.size) : sizeRaw(sql, key);
}

/** Something names a file the storage does not have. */
export class LostFile extends Error {
  constructor() {
    super("No está en el almacenamiento.");
  }
}

/** Days a plain original waits once its file is encrypted: a database restored from before needs it. */
const ORIGINAL_DAYS = 7;

/** Read the whole encrypted file, which must be the one its SHA-256 says. */
async function checkSealed(sql: Sql, row: Sealed, key: string): Promise<void> {
  const manifest = {
    storageKey: key,
    parts: JSON.parse(row.parts) as number[],
    sha256: row.sha256,
  };
  const { fileKey } = await unwrapFileKey(readingKeys(), row.sealed_key, manifest);
  const hash = createHash("sha256");
  const read = (from: number, to: number) => readRaw(sql, row.location, from, to);
  for await (const piece of openRange(fileKey, manifest, read)) hash.update(piece);
  if (hash.digest("hex") !== row.sha256) throw new DamagedFile();
}

/** The contents in parts of PART_SIZE; a single empty one when there is nothing. */
async function* inParts(body: ReadableStream<Uint8Array> | Uint8Array): AsyncGenerator<Buffer> {
  let held: Uint8Array[] = [];
  let size = 0;
  let any = false;
  const source =
    body instanceof Uint8Array ? [body] : (body as unknown as AsyncIterable<Uint8Array>);
  for await (let piece of source) {
    while (size + piece.byteLength >= PART_SIZE) {
      const cut = PART_SIZE - size;
      yield Buffer.concat([...held, piece.subarray(0, cut)]);
      any = true;
      piece = piece.subarray(cut);
      held = [];
      size = 0;
    }
    if (piece.byteLength) held.push(piece);
    size += piece.byteLength;
  }
  if (size || !any) yield Buffer.concat(held);
}

/**
 * Encrypt a file stored plain. The encrypted one is written apart and read back whole before
 * anything points at it, and the original stays some days more. The storage key does not change.
 * False when there was nothing to do: it was encrypted or deleted meanwhile.
 */
export async function encryptStored(sql: Sql, key: string): Promise<boolean> {
  const keys = await writingKeys(sql);
  if (!keys || (await sealedRow(sql, key))) return false;
  const began = await sql<{ at: string }>`select now()::text as at`;
  const size = await sizeRaw(sql, key);
  const plain = size === null ? null : await getRaw(sql, key);
  if (!plain) throw new LostFile();
  const location = newLocation(key);
  // Written down first: if this is cut, what it leaves is deleted.
  await sql`
    insert into blob_deletion (key, next_at) values (${location}, now() + interval '1 day')
  `;
  const fileKey = newFileKey();
  try {
    const uploadId = await startRaw(sql, location, "application/octet-stream");
    const parts: number[] = [];
    const sent: { part: number; etag: string }[] = [];
    const hash = createHash("sha256");
    try {
      for await (const piece of inParts(plain.body)) {
        hash.update(piece);
        const sealed = sealPart(fileKey, key, parts.length, piece);
        parts.push(piece.byteLength);
        const etag = await partRaw(sql, location, uploadId, parts.length, sealed);
        sent.push({ part: parts.length, etag });
      }
    } catch (error) {
      await abortRaw(sql, location, uploadId);
      throw error;
    }
    const manifest = { storageKey: key, parts, sha256: hash.digest("hex") };
    const stored = await finishRaw(sql, location, uploadId, sent);
    if (plainSize(manifest) !== size || stored !== storedSize(manifest)) throw new DamagedFile();
    const sealed_key = await wrapFileKey(keys, fileKey, manifest);
    const row = {
      location,
      sealed_key,
      parts: JSON.stringify(parts),
      size,
      sha256: manifest.sha256,
    };
    await checkSealed(sql, row, key);
    // Not if it was replaced, deleted or left without a document while this worked.
    const saved = await sql`
      with saved as (
        insert into blob_crypto (storage_key, location, format, sealed_key, parts, size, sha256)
        select ${key}, ${location}, ${FORMAT}::int, ${sealed_key}, ${row.parts}, ${size}::bigint,
          ${row.sha256}
        where not exists (
            select 1 from blob_deletion where key = ${key} and requested_at >= ${began[0]!.at}::timestamptz
          ) and (
            exists (select 1 from vault_doc where file_key = ${key})
            or exists (select 1 from vault_doc_version where file_key = ${key})
            or exists (select 1 from mail_attachment where storage_key = ${key})
          )
        on conflict (storage_key) do nothing
        returning storage_key
      )
      insert into blob_deletion (key, next_at)
      select storage_key, now() + ${ORIGINAL_DAYS}::int * interval '1 day' from saved
      on conflict (key) do update set requested_at = now(), next_at = excluded.next_at, attempts = 0,
        done_at = null
      returning key
    `;
    if (!saved.length) await discard(sql, location);
    return saved.length > 0;
  } catch (error) {
    await discard(sql, location);
    throw error;
  } finally {
    fileKey.fill(0);
  }
}

/** Drop an encrypted file and its key; false when the file is not encrypted. */
async function dropSealed(sql: Sql, key: string): Promise<boolean> {
  const gone = await sql<{ key: string }>`
    with gone as (delete from blob_crypto where storage_key = ${key} returning location)
    insert into blob_deletion (key) select location from gone
    on conflict (key) do update set requested_at = now(), next_at = now(), attempts = 0, done_at = null
    returning key
  `;
  for (const row of gone) await attempt(sql, row.key, (item) => eraseRaw(sql, item));
  return gone.length > 0;
}

/** Delete a file and, if it is encrypted, its key: from then on the bytes cannot be opened. */
export async function deleteBlob(sql: Sql, key: string): Promise<void> {
  if (await dropSealed(sql, key)) {
    // Its plain original does not wait any longer.
    const original = await sql`select 1 from blob_deletion where key = ${key} and done_at is null`;
    if (original.length) await attempt(sql, key, (item) => eraseRaw(sql, item));
    return;
  }
  if (blobBackend() === "postgres") await eraseRaw(sql, key);
  else await eraseBlob(sql, key, (item) => eraseRaw(sql, item));
  // It may have been encrypted just now.
  await dropSealed(sql, key);
}

/** Ask again for the deletions the storage did not confirm, and forget abandoned uploads. */
export async function retryBlobDeletions(sql: Sql): Promise<void> {
  const stale = await sql<{ storage_key: string; upload_id: string }>`
    select storage_key, upload_id from blob_upload where created_at < now() - interval '7 days' limit 50
  `;
  for (const row of stale) await abortUpload(sql, row.storage_key, row.upload_id);
  const { deleted, pending } = await retryDeletions(sql, async (item) => {
    // A plain original only goes while its encrypted file opens.
    const row = await sealedRow(sql, item);
    if (row) await checkSealed(sql, row, item);
    return eraseRaw(sql, item);
  });
  if (deleted) console.log(`[blobs] ${deleted} pending deletions done, ${pending} left`);
}
