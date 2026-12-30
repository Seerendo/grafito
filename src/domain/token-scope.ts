/** What a personal token may be used for: where, whether it can write, and until when. */

export const TOKEN_SURFACES = ["rest", "mcp", "webdav"] as const;
export type TokenSurface = (typeof TOKEN_SURFACES)[number];

/** Days offered when creating a token; 0 is no expiry. */
export const TOKEN_DAYS = [0, 30, 90, 365] as const;

/** The permission each one asks for. */
export const SURFACE_KEY: Record<TokenSurface, string> = {
  rest: "api.use",
  mcp: "mcp.use",
  webdav: "webdav.use",
};

/**
 * Who makes tokens is whoever has the API or the assistants in their role, also while they are
 * off. That they may use WebDAV is not enough: it was not before, and with a second factor a token
 * is what gets in without it.
 */
export const makesTokens = (inRole: (key: string) => boolean): boolean =>
  inRole(SURFACE_KEY.rest) || inRole(SURFACE_KEY.mcp);

export type TokenLimits = { surfaces: TokenSurface[]; readOnly: boolean };

/** Unknown names are dropped, so a damaged value grants less, never more. */
export function parseSurfaces(value: string): TokenSurface[] {
  const given = value.split(",").map((item) => item.trim());
  return TOKEN_SURFACES.filter((surface) => given.includes(surface));
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS", "PROPFIND"]);

/** Why a token may not make this request, or null when it may. */
export function tokenRefusal(
  limits: TokenLimits,
  surface: TokenSurface,
  method: string,
): string | null {
  if (!limits.surfaces.includes(surface)) return "Este token no sirve para este acceso.";
  // MCP is always POST: its writing tools are left out instead (server/mcp/tools.ts).
  if (surface !== "mcp" && limits.readOnly && !READ_METHODS.has(method.toUpperCase()))
    return "Este token es de solo lectura.";
  return null;
}
