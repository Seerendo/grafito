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
