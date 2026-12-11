/**
 * Pure pieces of the PDF viewer's own zoom and of following a PDF's internal links. The zoom is
 * a multiple of the page width that fits the viewer (1 = fit width); browser zoom never moves.
 * Destinations follow the PDF specification (ISO 32000, 12.3.2): a named destination, or an
 * explicit array of a page reference, a fit mode and its coordinates in PDF user space.
 */

export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;

/** The steps Ctrl + «+»/«−» and the toolbar buttons move through. */
export const ZOOM_STEPS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4,
] as const;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

/** The next step above (direction 1) or below (-1) the current zoom. */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  const current = clampZoom(zoom);
  if (direction > 0) return ZOOM_STEPS.find((step) => step > current + 0.001) ?? ZOOM_MAX;
  return [...ZOOM_STEPS].reverse().find((step) => step < current - 0.001) ?? ZOOM_MIN;
}

/** Pixels per wheel line and page, for wheel events that count in lines or pages. */
const LINE = 16;
const PAGE = 800;

/**
 * Zoom after one Ctrl/⌘ + wheel event (a trackpad pinch arrives as one too). Scrolling up zooms
 * in. Exponential, so a pinch feels the same at every zoom; one mouse notch (100 px) is about
 * 18 %. A single event never moves it by more than a factor of two.
 */
export function wheelZoom(zoom: number, deltaY: number, deltaMode = 0): number {
  const pixels = deltaY * (deltaMode === 1 ? LINE : deltaMode === 2 ? PAGE : 1);
  if (!Number.isFinite(pixels) || pixels === 0) return clampZoom(zoom);
  const bounded = Math.max(-350, Math.min(350, pixels));
  return clampZoom(zoom * Math.exp(-bounded * 0.002));
}

/** Zoom during a two-finger pinch: the start zoom scaled by how far the fingers moved apart. */
export function pinchZoom(startZoom: number, startDistance: number, distance: number): number {
  if (!(startDistance > 0) || !(distance > 0)) return clampZoom(startZoom);
  return clampZoom(startZoom * (distance / startDistance));
}

export function zoomPercent(zoom: number): number {
  return Math.round(clampZoom(zoom) * 100);
}

/**
 * Pixel ratio for a page's canvas: the screen's, lowered so one canvas stays under maxPixels
 * (PDF.js's own viewer uses 2^25), or a zoomed page would take hundreds of megabytes.
 */
export function canvasScale(width: number, height: number, dpr: number, maxPixels = 2 ** 25) {
  const ratio = dpr > 0 && Number.isFinite(dpr) ? dpr : 1;
  const area = width * height;
  if (!(area > 0)) return ratio;
  return Math.min(ratio, Math.sqrt(maxPixels / area));
}

/** Where a destination points on its page, in PDF user space; null means "keep as it is". */
export type DestPlace = { x: number | null; y: number | null };
export type DestTarget = DestPlace & { page: number };

const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** The coordinates of an explicit destination's fit mode (Fit and FitB carry none). */
export function destPlace(explicit: readonly unknown[]): DestPlace {
  const mode = (explicit[1] as { name?: unknown } | null | undefined)?.name;
  const args = explicit.slice(2);
  switch (mode) {
    case "XYZ":
      return { x: num(args[0]), y: num(args[1]) };
    case "FitH":
    case "FitBH":
      return { x: null, y: num(args[0]) };
    case "FitV":
    case "FitBV":
      return { x: num(args[0]), y: null };
    case "FitR":
      // left, bottom, right, top: show from the top-left corner.
      return { x: num(args[0]), y: num(args[3]) };
    default:
      return { x: null, y: null };
  }
}

/** What resolveDest needs of a PDF.js document. */
export type DestSource = {
  numPages: number;
  getDestination(id: string): Promise<unknown[] | null>;
  getPageIndex(ref: never): Promise<number>;
};

/**
 * The page (1-based) and place a link's destination points to: a name looked up in the
 * document, or an explicit array whose first item is a page reference or a 0-based page index.
 * Null when it points nowhere in this document.
 */
export async function resolveDest(doc: DestSource, dest: unknown): Promise<DestTarget | null> {
  try {
    const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const ref = explicit[0] as unknown;
    let index: number;
    if (typeof ref === "number") index = ref;
    else if (ref && typeof ref === "object") index = await doc.getPageIndex(ref as never);
    else return null;
    if (!Number.isInteger(index) || index < 0 || index >= doc.numPages) return null;
    return { page: index + 1, ...destPlace(explicit) };
  } catch {
    return null;
  }
}

/** The page a named navigation action (NextPage, PrevPage, FirstPage, LastPage) goes to. */
export function namedActionPage(action: string, current: number, numPages: number): number | null {
  const page =
    action === "NextPage"
      ? current + 1
      : action === "PrevPage"
        ? current - 1
        : action === "FirstPage"
          ? 1
          : action === "LastPage"
            ? numPages
            : null;
  return page !== null && page >= 1 && page <= numPages ? page : null;
}

/** Only web and mail links leave the viewer; anything else (javascript:, file:) is ignored. */
export function safeExternalUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    return ["http:", "https:", "mailto:"].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}
