import { federationMode, InvalidFederationMode } from "./mode.ts";

/**
 * A light Hub (FEDERATION_HUB_PROFILE=light) only governs other installations: it runs without
 * the services of the documents, so it has none of them. What it does have is listed here, and
 * whatever is not is refused: a new part of Grafito stays out until somebody adds it.
 */

export const HUB_PROFILES = ["full", "light"] as const;
export type HubProfile = (typeof HUB_PROFILES)[number];

/** Empty is full. Anything else unknown is an error, as with the mode. */
export function hubProfile(value: string | undefined): HubProfile {
  const given = value?.trim() || "full";
  const profile = HUB_PROFILES.find((item) => item === given);
  if (!profile) throw new InvalidFederationMode(given, "FEDERATION_HUB_PROFILE", HUB_PROFILES);
  return profile;
}

type Env = Record<string, string | undefined>;

/** In any other mode the profile says nothing. */
export const isLightHub = (env: Env): boolean =>
  federationMode(env.FEDERATION_MODE) === "hub" &&
  hubProfile(env.FEDERATION_HUB_PROFILE) === "light";

export const LIGHT_REASON =
  "Este Hub es ligero: solo administra otras instalaciones y no guarda documentos ni archivos.";

/** The files of server functions it answers (src/server/<name>.functions.ts). */
const MODULES = new Set([
  "admin",
  "audit",
  "auth",
  "directory",
  "federation",
  "mail",
  "orgs",
  "personal-data",
  "session",
  "visits",
]);
/** In them, what is about documents or their services. */
const REFUSED = new Set([
  "checkExtensions",
  "probeSources",
  "searchDocuments",
  "setPluginEnabled",
  "setSourceEnabled",
  "syncDocuments",
]);

export function lightFunction(filename: string, name: string): boolean {
  const module = /([^/\\]+)\.functions\.ts$/.exec(filename)?.[1];
  return !!module && MODULES.has(module) && !REFUSED.has(name);
}

const APIS = ["account", "auth", "federation", "health"];
/** Pages and addresses that open something shared, and other ways into the documents. */
const CLOSED = ["a", "compartidos", "dav", "f", "p", "shared", "wopi"];

export function lightPath(pathname: string): boolean {
  const [first = "", second = ""] = pathname.split("/").filter(Boolean);
  return first === "api" ? APIS.includes(second) : !CLOSED.includes(first);
}
