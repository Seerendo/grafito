/**
 * Levels a folder can be classified with, from the least to the most strict, and what each one
 * allows. They are Grafito's own, not an official scheme of any standard.
 */

export const LEVELS = ["public", "internal", "confidential", "restricted"] as const;
export type Level = (typeof LEVELS)[number];

export const LEVEL_LABEL: Record<Level, string> = {
  public: "Público",
  internal: "Interno",
  confidential: "Confidencial",
  restricted: "Restringido",
};

/** What was not classified. */
export const DEFAULT_LEVEL: Level = "internal";

export const ACTIONS = ["publicLink", "mcp", "download", "index"] as const;
export type ClassAction = (typeof ACTIONS)[number];

export const ACTION_LABEL: Record<ClassAction, string> = {
  publicLink: "Enlaces públicos",
  mcp: "Agentes (MCP)",
  download: "Descargar",
  index: "Buscar en el contenido",
};

export type ClassPolicy = Record<Level, Record<ClassAction, boolean>>;

const all = { publicLink: true, mcp: true, download: true, index: true };

/** What is not classified behaves as before there were levels. */
export const DEFAULT_POLICY: ClassPolicy = {
  public: all,
  internal: all,
  confidential: { ...all, publicLink: false },
  restricted: { publicLink: false, mcp: false, download: false, index: true },
};

export function isLevel(value: unknown): value is Level {
  return LEVELS.includes(value as Level);
}

/** A saved policy; null when anything is missing, so a damaged one never opens what it closed. */
export function parsePolicy(value: unknown): ClassPolicy | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, Record<string, unknown> | undefined>;
  const policy = {} as ClassPolicy;
  for (const level of LEVELS) {
    policy[level] = {} as Record<ClassAction, boolean>;
    for (const action of ACTIONS) {
      const allowed = source[level]?.[action];
      if (typeof allowed !== "boolean") return null;
      policy[level][action] = allowed;
    }
  }
  return policy;
}

export function stricter(a: Level, b: Level): Level {
  return LEVELS.indexOf(a) >= LEVELS.indexOf(b) ? a : b;
}

/** The strictest level among a folder and the ones above it. */
export function levelOf(
  parents: ReadonlyMap<string, string | null>,
  marks: ReadonlyMap<string, Level>,
  folderId: string | null,
): Level {
  let found: Level | null = null;
  const seen = new Set<string>();
  for (let id = folderId; id && !seen.has(id); id = parents.get(id) ?? null) {
    seen.add(id);
    const mark = marks.get(id);
    if (mark) found = found ? stricter(found, mark) : mark;
  }
  return found ?? DEFAULT_LEVEL;
}
