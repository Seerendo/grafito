/**
 * Names of uploaded folders and files, fitted to what the server stores. The server limits each
 * name, not the whole path (folders are created one at a time and storage keys never come from
 * a path), so a deep folder with a path of any length uploads as long as each part fits:
 * importFolder and createSharedPortfolio take folder names up to MAX_FOLDER_NAME characters;
 * /api/files/uploads, uploads.complete and addSharedFile take file names and titles up to
 * MAX_FILE_NAME. A longer name is shortened here, keeping its start, its extension and a short
 * mark of the full name, so two long names that start alike stay apart and dropping the same
 * folder again finds what it uploaded the first time.
 */

/** Characters (UTF-16 units, as zod counts them) of a folder name the server accepts. */
export const MAX_FOLDER_NAME = 120;
/** Characters of a file name, and of a document title, the server accepts. */
export const MAX_FILE_NAME = 200;
/**
 * Room left in an upload's title for the number that keeps it unique in its folder ("Informe 2").
 */
export const TITLE_ROOM = 8;
/** Characters a path inside a drop may have; past this an entry is refused, not shortened. */
export const MAX_UPLOAD_PATH = 32_768;

const ELLIPSIS = "…";

/** Stable mark of a text: a 53-bit hash (cyrb53), base 36, so distinct names keep apart. */
function mark(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, "0");
}

/** The longest start of text, in whole characters, that is at most max units long. */
function cut(text: string, max: number): string {
  let out = "";
  for (const char of text) {
    if (out.length + char.length > max) break;
    out += char;
  }
  return out;
}

/**
 * The extension kept when a file name is shortened: one as long as the longest the extension
 * rules take (20 characters and the dot), after a non-empty stem, so the server judges the
 * shortened name as it would the full one.
 */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  const extension = name.slice(dot);
  return extension.length <= 21 ? extension : "";
}

/**
 * The name shortened to at most max characters, or the name itself when it fits. A file keeps
 * its extension; the start of the stem stays, then "…" and a mark of the full name.
 */
export function fitName(name: string, max: number, kind: "folder" | "file" = "file"): string {
  if (name.length <= max) return name;
  const extension = kind === "file" ? extensionOf(name) : "";
  const tail = `${ELLIPSIS}${mark(name)}${extension}`;
  const stem = cut(name.slice(0, name.length - extension.length), max - tail.length).trimEnd();
  return `${stem}${tail}`;
}

/** The name a folder of a drop is created with. */
export function uploadFolderName(name: string): string {
  return fitName(name, MAX_FOLDER_NAME, "folder");
}

/** The name a file of a drop is stored under. */
export function uploadFileName(name: string): string {
  return fitName(name, MAX_FILE_NAME, "file");
}

/** The start of an uploaded document's title, with room for the number that keeps it unique. */
export function uploadTitleBase(base: string): string {
  return fitName(base, MAX_FILE_NAME - TITLE_ROOM, "folder");
}

/** Why an entry of a drop cannot be uploaded at all, in Spanish; null when it can. */
export function uploadPathProblem(path: string): string | null {
  if (path.length <= MAX_UPLOAD_PATH) return null;
  const name = path.split("/").pop() ?? path;
  return `La ruta de «${fitName(name, 80)}» es demasiado larga (${path.length} caracteres; el máximo es ${MAX_UPLOAD_PATH}).`;
}

/** Why a file of a drop could not be read from the computer, in Spanish. */
export function unreadableMessage(path: string, kind: "file" | "listing" = "file"): string {
  const parts = path.split("/");
  if (kind === "listing") {
    const folder = parts[parts.length - 1] ?? path;
    return `No se pudo leer todo el contenido de la carpeta «${fitName(folder, 80)}»; puede que su ruta sea demasiado larga para el sistema. Lo que se pudo leer se sube.`;
  }
  const name = parts.pop() ?? path;
  return `No se pudo leer «${fitName(name, 80)}» del equipo; puede que su ruta sea demasiado larga para el sistema. Muévelo a una carpeta con una ruta más corta y vuelve a subirlo.`;
}
