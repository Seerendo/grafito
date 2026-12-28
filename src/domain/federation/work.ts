import { z } from "zod";
import { itemId } from "./search.ts";

/**
 * Packages of the projects of another instance, cited here: the browser of whoever looks asks
 * there, for them, and gets a title and a state. No date of here depends on one of there.
 */

export const WORK_PATH = "/api/federation/work";
export const WORK_WAIT_MS = 8000;
/** In a package, and in one question. */
export const CITED_MOST = 20;
export const WORK_ASKED_A_MINUTE = 60;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A reference, as ABC-0042, or an id. */
const name = z.string().regex(/^[\w-]{1,80}$/);

export const workQuestion = z.strictObject({ packages: z.array(name).min(1).max(CITED_MOST) });
export type WorkQuestion = z.infer<typeof workQuestion>;

const cited = z.object({
  /** As it was asked for. */
  asked: name,
  projectId: itemId,
  id: itemId,
  ref: z.string().max(40),
  title: z.string().max(200),
  state: z.string().max(80),
  closed: z.boolean(),
  due: day.nullable(),
});
export type CitedWork = z.infer<typeof cited>;
/** What comes from another instance is checked with this. One that is not there says nothing. */
export const workAnswer = z.object({ packages: z.array(cited).max(CITED_MOST) });
export type WorkAnswer = z.infer<typeof workAnswer>;

/** The address of a package, as «Copiar enlace» gives it: of which of these instances, and which. */
export function readCitation<Place extends { url: string }>(
  text: string,
  places: readonly Place[],
): { place: Place; name: string } | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  const place = places.find((one) => one.url === url.origin);
  const asked = name.safeParse(url.searchParams.get("work"));
  return place && url.pathname === "/projects" && asked.success
    ? { place, name: asked.data }
    : null;
}
