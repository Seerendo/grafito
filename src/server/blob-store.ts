import { AwsClient } from "aws4fetch";
import type { Sql } from "@/lib/db";
import { objectStorageEnv } from "./platform.ts";

/**
 * Bytes by key, as they are stored: MinIO/S3 when configured, otherwise file_blob in Postgres
 * (migration 0011). Only blobs.ts uses this; it decides what is encrypted.
 */

type S3 = { client: AwsClient; base: string };

function s3(): S3 | null {
  const env = objectStorageEnv();
  if (!env) return null;
  return {
    client: new AwsClient({
      accessKeyId: env.accessKey,
      secretAccessKey: env.secretKey,
      service: "s3",
      region: env.region,
    }),
    base: `${env.endpoint}/${encodeURIComponent(env.bucket)}`,
  };
}

function objectUrl(store: S3, key: string, query = ""): string {
  const path = key.split("/").map(encodeURIComponent).join("/");
  return `${store.base}/${path}${query ? `?${query}` : ""}`;
}

async function expectOk(response: Response, action: string): Promise<Response> {
  if (response.ok) return response;
  const detail = await response.text().catch(() => "");
  throw new Error(
    `Almacenamiento de archivos: ${action} respondió ${response.status}. ${detail.slice(0, 200)}`,
  );
}

/** Start an upload and return its multipart identifier. */
export async function startRaw(sql: Sql, key: string, mime: string): Promise<string> {
  const store = s3();
  if (!store) {
    await sql`insert into file_blob (key, data) values (${key}, ''::bytea) on conflict (key) do update set data = ''::bytea`;
    return key;
  }
  const response = await expectOk(
    await store.client.fetch(objectUrl(store, key, "uploads="), {
      method: "POST",
      headers: { "content-type": mime },
    }),
    "iniciar la subida",
  );
  const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(await response.text())?.[1];
  if (!uploadId)
    throw new Error("Almacenamiento de archivos: no devolvió el identificador de la subida.");
  return uploadId;
}

/** Upload a one-based part and return its ETag, empty for Postgres. */
export async function partRaw(
  sql: Sql,
  key: string,
  uploadId: string,
  part: number,
  bytes: Uint8Array,
): Promise<string> {
  const store = s3();
  if (!store) {
    await sql`update file_blob set data = data || ${bytes} where key = ${key}`;
    return "";
  }
  const query = `partNumber=${part}&uploadId=${encodeURIComponent(uploadId)}`;
  const response = await expectOk(
    await store.client.fetch(objectUrl(store, key, query), {
      method: "PUT",
      body: bytes as Uint8Array<ArrayBuffer>,
    }),
    "subir una parte",
  );
  return response.headers.get("etag") ?? "";
}

/** Finish upload and return final size. */
export async function finishRaw(
  sql: Sql,
  key: string,
  uploadId: string,
  parts: { part: number; etag: string }[],
): Promise<number> {
  const store = s3();
  if (!store) {
    const rows = await sql<{
      size: number;
    }>`select length(data) as size from file_blob where key = ${key}`;
    if (!rows[0]) throw new Error("La subida no existe.");
    return Number(rows[0].size);
  }
  const body =
    "<CompleteMultipartUpload>" +
    parts
      .sort((a, b) => a.part - b.part)
      .map(
        (item) =>
          `<Part><PartNumber>${item.part}</PartNumber><ETag>${escapeXml(item.etag)}</ETag></Part>`,
      )
      .join("") +
    "</CompleteMultipartUpload>";
  const response = await expectOk(
    await store.client.fetch(objectUrl(store, key, `uploadId=${encodeURIComponent(uploadId)}`), {
      method: "POST",
      body,
      headers: { "content-type": "application/xml" },
    }),
    "cerrar la subida",
  );
  const text = await response.text();
  if (text.includes("<Error>"))
    throw new Error("Almacenamiento de archivos: no se pudo cerrar la subida.");
  const head = await expectOk(
    await store.client.fetch(objectUrl(store, key), { method: "HEAD" }),
    "leer el tamaño",
  );
  return Number(head.headers.get("content-length") ?? 0);
}

/** Abort an incomplete upload. */
export async function abortRaw(sql: Sql, key: string, uploadId: string): Promise<void> {
  const store = s3();
  if (!store) {
    await sql`delete from file_blob where key = ${key}`;
    return;
  }
  await store.client
    .fetch(objectUrl(store, key, `uploadId=${encodeURIComponent(uploadId)}`), { method: "DELETE" })
    .catch(() => undefined);
}

/** Store bytes at once for small files and legacy migration. */
export async function putRaw(
  sql: Sql,
  key: string,
  bytes: Uint8Array,
  mime: string,
): Promise<void> {
  const store = s3();
  if (!store) {
    await sql`insert into file_blob (key, data) values (${key}, ${bytes}) on conflict (key) do update set data = excluded.data`;
    return;
  }
  await expectOk(
    await store.client.fetch(objectUrl(store, key), {
      method: "PUT",
      body: bytes as Uint8Array<ArrayBuffer>,
      headers: { "content-type": mime },
    }),
    "guardar el archivo",
  );
}

/**
 * Node cancels a body nobody has started to read once its response is garbage collected, and it
 * then reads as empty, without an error. The response has to live as long as its body.
 */
const held = new WeakMap<ReadableStream, Response>();

/** Read a file, forwarding Range to S3 for partial PDF/video access. */
export async function getRaw(
  sql: Sql,
  key: string,
  range?: string | null,
): Promise<{
  body: ReadableStream<Uint8Array> | Uint8Array;
  status: number;
  headers: Record<string, string>;
} | null> {
  const store = s3();
  if (!store) {
    const rows = await sql<{
      data: Uint8Array;
    }>`select data from file_blob where key = ${key} limit 1`;
    if (!rows[0]) return null;
    const data = new Uint8Array(rows[0].data);
    return { body: data, status: 200, headers: { "content-length": String(data.byteLength) } };
  }
  const response = await store.client.fetch(objectUrl(store, key), {
    method: "GET",
    headers: range ? { range } : {},
  });
  if (response.status === 404) return null;
  await expectOk(response, "leer el archivo");
  const headers: Record<string, string> = {};
  for (const name of [
    "content-length",
    "content-range",
    "accept-ranges",
    "etag",
    "last-modified",
  ]) {
    const value = response.headers.get(name);
    if (value) headers[name] = value;
  }
  if (response.body) held.set(response.body, response);
  return { body: response.body ?? new Uint8Array(), status: response.status, headers };
}

/** Stored file size, or null when absent. */
export async function sizeRaw(sql: Sql, key: string): Promise<number | null> {
  const store = s3();
  if (!store) {
    const rows = await sql<{
      size: unknown;
    }>`select octet_length(data) as size from file_blob where key = ${key} limit 1`;
    return rows[0] ? Number(rows[0].size) : null;
  }
  const response = await store.client.fetch(objectUrl(store, key), { method: "HEAD" });
  if (response.status === 404) return null;
  await expectOk(response, "leer el tamaño");
  const size = Number(response.headers.get("content-length"));
  return Number.isFinite(size) ? size : null;
}

/** Ask the storage to delete a key; false when it did not confirm it. */
export async function eraseRaw(sql: Sql, key: string): Promise<boolean> {
  const store = s3();
  if (!store) {
    await sql`delete from file_blob where key = ${key}`;
    return true;
  }
  const response = await store.client.fetch(objectUrl(store, key), { method: "DELETE" });
  return response.ok || response.status === 404;
}

/** Stored bytes [from, to), for what is read a piece at a time. */
export async function readRaw(
  sql: Sql,
  key: string,
  from: number,
  to: number,
): Promise<AsyncIterable<Uint8Array>> {
  if (!s3()) {
    const rows = await sql<{ data: Uint8Array }>`
      select substring(data from ${from + 1}::int for ${to - from}::int) as data from file_blob where key = ${key}
    `;
    return (async function* () {
      if (rows[0]) yield new Uint8Array(rows[0].data);
    })();
  }
  const blob = await getRaw(sql, key, `bytes=${from}-${to - 1}`);
  if (!blob) throw new Error("Almacenamiento de archivos: falta el objeto cifrado.");
  return blob.body as unknown as AsyncIterable<Uint8Array>;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
