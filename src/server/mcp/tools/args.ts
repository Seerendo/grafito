/** Parse model arguments supplied as text. */

export function text(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string"
    ? value
    : value === undefined || value === null
      ? ""
      : String(value);
}

/** cells is JSON text because the tool schema does not support nested objects. */
export function namedCells(args: Record<string, unknown>): Record<string, unknown> | null {
  const raw = args.cells;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
    return null;
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  return {};
}

/** sí/no as an agent may write it; undefined when it says neither. */
export function yesNo(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value !== "string") return undefined;
  const text = value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (["si", "true", "yes", "1", "varios", "multiple"].includes(text)) return true;
  if (["no", "false", "0", "uno", "single"].includes(text)) return false;
  return undefined;
}

function plain(value: unknown): string {
  return typeof value === "string"
    ? value
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\s+/g, " ")
    : "";
}

const ACCESS_WORDS: Record<string, "none" | "read" | "edit" | "admin"> = {
  read: "read",
  lectura: "read",
  "solo lectura": "read",
  leer: "read",
  ver: "read",
  lector: "read",
  reader: "read",
  edit: "edit",
  edicion: "edit",
  editar: "edit",
  editor: "edit",
  escritura: "edit",
  "puede editar": "edit",
  write: "edit",
  admin: "admin",
  administrador: "admin",
  administrar: "admin",
  administracion: "admin",
  none: "none",
  ninguno: "none",
  nada: "none",
  "sin acceso": "none",
  quitar: "none",
  revocar: "none",
  remove: "none",
};

/** A permission as an agent may write it: read, edit, admin or none (to take it away). */
export function accessWord(value: unknown): "none" | "read" | "edit" | "admin" | undefined {
  return ACCESS_WORDS[plain(value)];
}

/** public or private, in Spanish or English. */
export function visibilityWord(value: unknown): "public" | "private" | undefined {
  const word = plain(value);
  if (["public", "publica", "publico", "enlace publico"].includes(word)) return "public";
  if (["private", "privada", "privado"].includes(word)) return "private";
  return undefined;
}

/** document or portfolio; null when not said (either may be meant). */
export function kindWord(value: unknown): "document" | "portfolio" | null | undefined {
  const word = plain(value);
  if (!word) return null;
  if (["document", "documento", "nota", "note", "archivo", "file", "tabla", "table"].includes(word))
    return "document";
  if (["portfolio", "portafolio", "carpeta", "folder"].includes(word)) return "portfolio";
  return undefined;
}
