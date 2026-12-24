/** What a vault row or icon carries when dragged: the directory and the desktop share it. */

export const DOC_MIME = "application/x-grafito-document";
export const PORT_MIME = "application/x-grafito-portfolio";
/** JSON selection keys for dragging multiple Ctrl/Shift-selected items. */
export const MANY_MIME = "application/x-grafito-many";

/** JSON of what is dragged inside a shared folder or a workspace: it never leaves it. */
const SHARED_MIME = "application/x-grafito-shared";

export function writeShared(data: DataTransfer, shareId: string, keys: readonly string[]): void {
  data.setData(SHARED_MIME, JSON.stringify({ shareId, keys }));
  data.effectAllowed = "move";
}

/** Before the drop the browser tells the types of a drag, never what it carries. */
export function isSharedDrag(data: DataTransfer): boolean {
  return [...data.types].includes(SHARED_MIME);
}

export function readShared(data: DataTransfer): { shareId: string; keys: string[] } | null {
  try {
    const value = JSON.parse(data.getData(SHARED_MIME) || "null") as {
      shareId?: unknown;
      keys?: unknown;
    } | null;
    if (typeof value?.shareId !== "string" || !Array.isArray(value.keys)) return null;
    return { shareId: value.shareId, keys: value.keys.map(String) };
  } catch {
    return null;
  }
}

export function isVaultDrag(data: DataTransfer): boolean {
  const types = [...data.types];
  return (
    types.includes(DOC_MIME) ||
    types.includes(PORT_MIME) ||
    types.includes(MANY_MIME) ||
    types.includes("text/plain")
  );
}

/** Rows or icons of one's own Carpeta Personal. */
export function isPersonalDrag(data: DataTransfer): boolean {
  return [DOC_MIME, PORT_MIME, MANY_MIME].some((type) => data.types.includes(type));
}

export function readMany(
  data: DataTransfer,
): { kind: "document" | "portfolio"; id: string }[] | null {
  try {
    const keys = JSON.parse(data.getData(MANY_MIME) || "null") as string[] | null;
    return Array.isArray(keys) ? itemsOf(keys) : null;
  } catch {
    return null;
  }
}

/** The documents and folders some row keys name. */
export function itemsOf(keys: readonly string[]): { kind: "document" | "portfolio"; id: string }[] {
  return keys.flatMap((key): { kind: "document" | "portfolio"; id: string }[] =>
    key.startsWith("doc:")
      ? [{ kind: "document" as const, id: key.slice(4) }]
      : key.startsWith("port:")
        ? [{ kind: "portfolio" as const, id: key.slice(5) }]
        : [],
  );
}

export function readDrag(
  data: DataTransfer,
): { kind: "document" | "portfolio"; id: string } | null {
  const portfolio = data.getData(PORT_MIME);
  if (portfolio) return { kind: "portfolio", id: portfolio };
  const document = data.getData(DOC_MIME);
  if (document) return { kind: "document", id: document };
  const plain = data.getData("text/plain");
  if (plain.startsWith("port:")) return { kind: "portfolio", id: plain.slice(5) };
  if (plain.startsWith("doc:")) return { kind: "document", id: plain.slice(4) };
  return null;
}
