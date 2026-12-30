import { OCR_BYTES, ocrEnabled, scanText } from "./index/ocr.ts";
import { indexBody } from "@/domain/search-text";
import { officeText } from "./office-text.ts";
import { blockUnsafeBlob } from "./clamav";
import type { Sql } from "@/lib/db";
import { joinPages, pagePlainText, type PageRange } from "@/domain/vault/pdf-text";
import type { Document, VaultFile } from "@/domain/vault/types";
import { blobSize, deleteBlob, getBlob, putBlob, readBlob } from "./blobs";

/**
 * Server file keys, legacy data-URL conversion and safe HTTP delivery. Objects live under
 * vault/<userId>/<uuid>; browsers may reference only their own keys.
 */

export function newFileKey(userId: string): string {
  return `vault/${userId}/${crypto.randomUUID()}`;
}

export function ownsKey(userId: string, key: string): boolean {
  return key.startsWith(`vault/${userId}/`) && !key.includes("..");
}

/**
 * Whether userId may still use a key of their own: what they gave to somebody else keeps the key
 * it had (see transfer.ts) and is no longer theirs to read, change or delete.
 */
export async function holdsKey(sql: Sql, userId: string, key: string): Promise<boolean> {
  if (!ownsKey(userId, key)) return false;
  const others = await sql`
    select 1 from vault_doc where file_key = ${key} and user_id <> ${userId}
    union all
    select 1 from vault_doc_version where file_key = ${key} and user_id <> ${userId}
    limit 1
  `;
  return others.length === 0;
}

/**
 * Decode data URLs with optional parameters and base64; non-base64 content is normally
 * percent-escaped text.
 */
export function decodeDataUrl(dataUrl: string): { mime: string; bytes: Buffer } | null {
  const match = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/s.exec(dataUrl);
  if (!match) return null;
  const data = match[3] ?? "";
  if (/;base64/i.test(match[2] ?? ""))
    return { mime: match[1] ?? "", bytes: Buffer.from(data, "base64") };
  let text = data;
  try {
    text = decodeURIComponent(data);
  } catch {
    /* No valid escapes; retain the original. */
  }
  return { mime: match[1] ?? "", bytes: Buffer.from(text, "utf8") };
}

/**
 * Store legacy/sample data-URL content and replace it with a key. Reject keys belonging to
 * another user.
 */
export async function storeIncomingFile(
  sql: Sql,
  userId: string,
  file: VaultFile | null,
): Promise<{ file: VaultFile | null; converted: boolean }> {
  if (!file) return { file: null, converted: false };
  if (file.key) {
    if (!(await holdsKey(sql, userId, file.key))) throw new Error("Ese archivo no es tuyo.");
    return {
      file: { name: file.name, mime: file.mime, key: file.key, size: file.size },
      converted: false,
    };
  }
  const decoded = file.dataUrl ? decodeDataUrl(file.dataUrl) : null;
  if (!decoded) return { file: { name: file.name, mime: file.mime }, converted: false };
  const key = newFileKey(userId);
  await putBlob(sql, key, decoded.bytes, file.mime || decoded.mime);
  // Embedded bytes are scanned too; a refused file keeps its name and loses its content.
  if (await blockUnsafeBlob(sql, key))
    return { file: { name: file.name, mime: file.mime }, converted: true };
  return {
    file: { name: file.name, mime: file.mime, key, size: decoded.bytes.byteLength },
    converted: true,
  };
}

const migrated = new Set<string>();

/**
 * Migrate embedded file_data to storage once per user/process, assigning revisions so clients
 * replace cached bytes with keys.
 */
export async function migrateLegacyFiles(
  sql: Sql,
  userId: string,
  nextRevision: () => Promise<number>,
): Promise<void> {
  if (migrated.has(userId)) return;
  const rows = await sql<{ id: string; file_mime: string | null; file_data: string }>`
    select id, file_mime, file_data from vault_doc
    where user_id = ${userId} and file_data is not null and file_key is null
  `;
  if (rows.length > 0) {
    const rev = await nextRevision();
    for (const row of rows) {
      const decoded = decodeDataUrl(row.file_data);
      if (!decoded) continue;
      const key = newFileKey(userId);
      await putBlob(sql, key, decoded.bytes, row.file_mime || decoded.mime);
      await sql`
        update vault_doc set file_key = ${key}, file_size = ${decoded.bytes.byteLength}, file_data = null, rev = ${rev}
        where user_id = ${userId} and id = ${row.id}
      `;
    }
  }
  migrated.add(userId);
}

export async function removeFile(sql: Sql, key: string | null | undefined): Promise<void> {
  if (key) await deleteBlob(sql, key);
}

/**
 * Delete account file objects before account deletion cascades its documents. Files of what they
 * gave to somebody else (see transfer.ts) keep their name and are that person's now.
 */
export async function removeUserFiles(sql: Sql, userId: string): Promise<void> {
  const rows = await sql<{ file_key: string }>`
    select file_key from vault_doc where user_id = ${userId} and file_key is not null
    union
    select file_key from vault_doc_version where user_id = ${userId} and file_key is not null
  `;
  for (const row of rows) await deleteBlob(sql, row.file_key);
  // Encrypted files no document names, such as an upload that was never used.
  const mine = `vault/${userId}/%`;
  const given = new Set(
    (
      await sql<{ key: string }>`
        select file_key as key from vault_doc where file_key like ${mine} and user_id <> ${userId}
        union select file_key from vault_doc_version where file_key like ${mine} and user_id <> ${userId}
        union select file_before from doc_signature where file_before like ${mine} and owner_id <> ${userId}
        union select file_after from doc_signature where file_after like ${mine} and owner_id <> ${userId}
      `
    ).map((row) => row.key),
  );
  const left = await sql<{ key: string }>`
    select storage_key as key from blob_crypto where storage_key like ${mine}
    union select key from file_blob where key like ${mine}
  `;
  for (const row of left) if (!given.has(row.key)) await deleteBlob(sql, row.key);
}

const TEXTUAL = /json|xml|svg|csv|markdown|javascript|yaml/;

/** Extract readable text from text formats, Office/OpenDocument files and text-bearing PDFs. */
export async function fileText(
  sql: Sql,
  doc: Document,
  max = 20_000,
  indexing = false,
  pages?: PageRange[],
): Promise<string | null> {
  const file = doc.file;
  if (!file) return null;
  const mime = (file.mime || "").toLowerCase();
  const office = /\.(docx|docm|pptx|xlsx|xlsm|odt|ods|odp)$/i.test(file.name);
  const drawing = /\.excalidraw$/i.test(file.name);
  // Check Office formats before MIME text detection: openxmlformats contains xml but represents ZIP bytes.
  const textual =
    !office &&
    !drawing &&
    (mime.startsWith("text/") ||
      TEXTUAL.test(mime) ||
      /\.(md|txt|csv|json|svg|xml|ya?ml|tex)$/i.test(file.name));
  const pdf = mime === "application/pdf" || /\.pdf$/i.test(file.name);
  const recognize = indexing && ocrEnabled();
  const photo =
    recognize && /\.(png|jpe?g)$/i.test(file.name) && !textual && !office && !drawing && !pdf;
  if (!textual && !office && !pdf && !drawing && !photo) return null;
  if (photo) {
    const size = file.key ? await blobSize(sql, file.key) : file.dataUrl?.length;
    if (!size || size > (file.key ? OCR_BYTES : (OCR_BYTES * 4) / 3 + 512)) return null;
  }
  let bytes: Uint8Array | null = null;
  if (file.key) bytes = await readBlob(sql, file.key);
  else if (file.dataUrl) bytes = decodeDataUrl(file.dataUrl)?.bytes ?? null;
  if (!bytes) return null;
  let raw: string | null;
  if (textual) raw = Buffer.from(bytes).toString("utf8");
  // Extract Office/OpenDocument text through office-text.ts.
  else if (office) raw = officeText(file.name, bytes);
  // Extract drawing text rather than raw Excalidraw scene JSON.
  else if (drawing) raw = drawingText(bytes);
  else if (photo) raw = await scanText(bytes);
  else {
    raw = await pdfText(bytes, max, pages);
    if (!raw?.trim() && recognize) raw = await scanText(bytes, pages);
  }
  if (!raw) return null;
  // Cleaned before it is cut, as the index has it: both count characters from the same place.
  raw = indexBody([raw], Infinity);
  return raw.length > max ? `${raw.slice(0, max)}\n…(recortado)` : raw;
}

/** Drawing text, one entry per line, or null when absent. */
function drawingText(bytes: Uint8Array): string | null {
  try {
    const scene = JSON.parse(Buffer.from(bytes).toString("utf8")) as {
      elements?: { type?: string; text?: string; isDeleted?: boolean }[];
    };
    const texts = (scene.elements ?? [])
      .filter((element) => element.type === "text" && !element.isDeleted && element.text?.trim())
      .map((element) => element.text!.trim());
    return texts.length ? texts.join("\n") : null;
  } catch {
    return null;
  }
}

type PdfProxy = {
  numPages: number;
  getPage: (page: number) => Promise<{ getTextContent: () => Promise<{ items: unknown[] }> }>;
  /** PDF.js 6 closes a document through the task that loaded it. */
  loadingTask: { destroy: () => Promise<void> | void };
};

/**
 * One string per PDF page, using the same item text as the viewer. Null when the file has no
 * extractable text. Indexing still uses the merged string from pdfText.
 */
export async function pdfPageTexts(
  bytes: Uint8Array,
): Promise<{ page: number; text: string }[] | null> {
  let document: PdfProxy | null = null;
  try {
    const { getDocumentProxy } = await import("unpdf");
    document = await getDocumentProxy(new Uint8Array(bytes));
    const pages: { page: number; text: string }[] = [];
    for (let page = 1; page <= document.numPages; page += 1) {
      const content = await (await document.getPage(page)).getTextContent();
      pages.push({ page, text: pagePlainText(content.items) });
    }
    return pages.some((item) => item.text.trim()) ? pages : null;
  } catch {
    return null;
  } finally {
    try {
      await document?.loadingTask.destroy();
    } catch {
      /* The document is already closed. */
    }
  }
}

/** Page text of a stored PDF, or null when the bytes or the text are missing. */
export async function documentPdfPages(
  sql: Sql,
  doc: Document,
): Promise<{ page: number; text: string }[] | null> {
  const file = doc.file;
  if (!file) return null;
  let bytes: Uint8Array | null = null;
  if (file.key) bytes = await readBlob(sql, file.key);
  else if (file.dataUrl) bytes = decodeDataUrl(file.dataUrl)?.bytes ?? null;
  if (!bytes) return null;
  return pdfPageTexts(bytes);
}

/**
 * PDF.js text extraction through unpdf, page by page, stopping once max characters are in hand:
 * a thousand-page PDF no longer has every page parsed for the first few that are kept, which
 * held up the whole server while large uploads were indexed. Null for textless scans.
 */
async function pdfText(
  bytes: Uint8Array,
  max: number,
  ranges?: PageRange[],
): Promise<string | null> {
  let document: PdfProxy | null = null;
  try {
    const { getDocumentProxy } = await import("unpdf");
    document = await getDocumentProxy(new Uint8Array(bytes));
    const pages: string[] = [];
    let length = 0;
    for (let page = 1; page <= document.numPages && length <= max; page += 1) {
      const content = await (await document.getPage(page)).getTextContent();
      const text = pagePlainText(content.items);
      pages.push(text);
      length += text.length + 2;
      // Let requests through between pages.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const value = joinPages(pages, ranges);
    return value || null;
  } catch {
    return null;
  } finally {
    try {
      await document?.loadingTask.destroy();
    } catch {
      /* Already closed. */
    }
  }
}

/** Potentially executable browser MIME types must download with isolation. */
const ACTIVE = /svg|html|xml|javascript/i;

/**
 * Inline images, PDFs, audio and video; download other files. Always apply nosniff and a
 * script-free CSP.
 */
export async function fileResponse(
  sql: Sql,
  file: { name: string; mime: string; key?: string | null; dataUrl?: string | null },
  options: { download: boolean; range?: string | null },
): Promise<Response | null> {
  const mime = file.mime || "application/octet-stream";
  const viewable =
    /^(image\/|video\/|audio\/)|^application\/pdf$/i.test(mime) && !ACTIVE.test(mime);
  const headers: Record<string, string> = {
    "content-type": mime,
    "content-disposition": `${viewable && !options.download ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    "x-content-type-options": "nosniff",
    "cache-control": "private, max-age=300",
    // Render PDFs in an application iframe. A video in a tab of its own plays itself (media-src).
    "x-frame-options": "SAMEORIGIN",
    "content-security-policy": `default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'${ACTIVE.test(mime) ? "; sandbox" : ""}`,
  };
  if (file.key) {
    const blob = await getBlob(sql, file.key, options.range);
    if (!blob) return null;
    return new Response(blob.body as BodyInit, {
      status: blob.status,
      headers: { ...headers, ...blob.headers },
    });
  }
  const decoded = file.dataUrl ? decodeDataUrl(file.dataUrl) : null;
  if (!decoded) return null;
  return new Response(new Uint8Array(decoded.bytes), {
    headers: { ...headers, "content-length": String(decoded.bytes.byteLength) },
  });
}
