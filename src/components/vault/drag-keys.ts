/** What a vault row or icon carries when dragged: the directory and the desktop share it. */

export const DOC_MIME = "application/x-grafito-document";
export const PORT_MIME = "application/x-grafito-portfolio";
/** JSON selection keys for dragging multiple Ctrl/Shift-selected items. */
export const MANY_MIME = "application/x-grafito-many";

export function isVaultDrag(data: DataTransfer): boolean {
  const types = [...data.types];
  return (
    types.includes(DOC_MIME) ||
    types.includes(PORT_MIME) ||
    types.includes(MANY_MIME) ||
    types.includes("text/plain")
  );
}

export function readMany(
  data: DataTransfer,
): { kind: "document" | "portfolio"; id: string }[] | null {
  try {
    const keys = JSON.parse(data.getData(MANY_MIME) || "null") as string[] | null;
    if (!Array.isArray(keys)) return null;
    return keys.flatMap((key): { kind: "document" | "portfolio"; id: string }[] =>
      key.startsWith("doc:")
        ? [{ kind: "document" as const, id: key.slice(4) }]
        : key.startsWith("port:")
          ? [{ kind: "portfolio" as const, id: key.slice(5) }]
          : [],
    );
  } catch {
    return null;
  }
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
