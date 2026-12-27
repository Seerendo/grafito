import {
  ChevronDown,
  ChevronUp,
  Files,
  ListTree,
  Maximize2,
  MessageSquare,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { PageViewport, PDFDocumentProxy } from "pdfjs-dist";
import { boxActions } from "@/domain/signature-rules";
import { stampBox } from "@/domain/signature-layout";
import { passageScore, phraseSpans, type Passage, type SearchPlace } from "@/domain/search-text";
import { anchorAt, linkKey, locate, type TextAnchor } from "@/domain/vault/anchor";
import {
  canvasScale,
  clampZoom,
  namedActionPage,
  pinchZoom,
  resolveDest,
  safeExternalUrl,
  stepZoom,
  wheelZoom,
  zoomPercent,
} from "@/domain/vault/pdf-nav";
import { pagePlainText } from "@/domain/vault/pdf-text";
import { placePopup } from "@/domain/vault/popup";
import type { ManualLink } from "@/domain/vault/types";
import { useContextMenu } from "@/components/ui/use-context-menu";
import type { ContextItem } from "@/components/ui/ContextMenu";
import {
  commentKey,
  deleteComment,
  loadComments,
  sendComment,
  useComments,
  type DocComment,
  type PdfNote,
} from "@/app/comments";
import { intl, t } from "@/app/i18n";
import { reportViewer } from "@/app/files";
import { missingPartText } from "@/app/missing-part";
import { isMissingPart } from "@/lib/missing-part";
import { printPdfDocument, usePrinter } from "@/app/print";
import { loadPdfJs, type PdfJs } from "./pdf-lib";
import { PdfPages } from "./PdfPages";

/**
 * PDF.js viewer supports phrase links, anchored comments, existing PDF annotations and Ctrl+F
 * text search. Highlights navigate to targets or comments. Render pages near the viewport; see
 * domain/vault/anchor.ts. The viewer has its own zoom (the browser's never moves while the
 * gesture is over it) and follows the PDF's links and outline; see domain/vault/pdf-nav.ts.
 */

/** Signature rectangle on the visible page. */
export type PdfSignBox = {
  id: string;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  signerName: string;
  status: string;
  mine: boolean;
  stale: boolean;
};

export type PdfSignLayer = {
  placing: boolean;
  canPlace: boolean;
  /** The viewer owns the file: removes any rectangle and rejects signatures. */
  isOwner: boolean;
  boxes: PdfSignBox[];
  onDrawn: (box: { page: number; x: number; y: number; w: number; h: number }) => void;
  onSign: (id: string) => void;
  onDecline: (id: string) => void;
  onRemove: (id: string) => void;
  onReject: (id: string) => void;
};

export type PdfViewProps = {
  url: string;
  /** PDF bytes already in memory (a LaTeX preview); url is then only a key. */
  data?: Uint8Array;
  title: string;
  links?: ManualLink[];
  targetTitle?: (id: string) => string | undefined;
  onLink?: (anchor: TextAnchor) => void;
  onOpen?: (targetId: string) => void;
  focus?: TextAnchor | null;
  onFocused?: () => void;
  /** Found by the general search: the viewer opens its own search at that passage. */
  search?: SearchPlace | null;
  onSearched?: () => void;
  notes?: { docId: string; shareId?: string };
  /** Changes after stamping to invalidate the browser's cached PDF. */
  reloadKey?: number;
  signatures?: PdfSignLayer;
  /** More for the toolbar: the signatures of the document. */
  tools?: ReactNode;
  /** It fills the window: no frame or margins of its own. */
  flush?: boolean;
  /** The document it prints as (app/print.ts); without one it does not print. */
  printAs?: string | null;
};

/** Whether the pages beside the PDF were closed, kept for the next one. */
const PAGES_KEY = "grafito.pdf.pages";
const pagesClosed = () => {
  try {
    return localStorage.getItem(PAGES_KEY) === "closed";
  } catch {
    return false;
  }
};
/** Under this width the pages open over the PDF, and only when asked. */
const NARROW = 640;

/**
 * Why PDF.js could not open a file: the download (expired link, missing object, server error),
 * the file itself (not a PDF, password) or the rendering.
 */
function pdfProblem(failure: unknown): { kind: string; message: string } {
  const name = failure instanceof Error ? failure.name : "";
  const status = (failure as { status?: number } | null)?.status ?? 0;
  if (name === "ResponseException" || name === "UnexpectedResponseException" || status) {
    if (status === 401 || status === 403)
      return {
        kind: `download ${status}`,
        message: "El enlace del archivo caducó o ya no tienes acceso. Vuelve a abrirlo.",
      };
    if (status === 404)
      return { kind: "download 404", message: "El servidor no encontró el archivo." };
    return { kind: `download ${status}`, message: "No se pudo descargar el PDF." };
  }
  if (name === "InvalidPDFException")
    return { kind: "invalid", message: "El archivo no es un PDF válido." };
  if (name === "PasswordException")
    return { kind: "password", message: "El PDF está protegido con contraseña." };
  return { kind: `render ${name}`.trim(), message: "No se pudo mostrar el PDF." };
}

/** A rectangle on a page, in fractions of the page's size, so it holds at any zoom. */
type Rect = { x: number; y: number; width: number; height: number };
type FindHit = { page: number; start: number; end: number };
type FindMark = { current: boolean };
/** Highlighted phrase representing a link target or comment IDs. */
type Mark = { key: string; exact: string; targetId?: string; noteIds?: string[]; rects: Rect[] };
type Picked = { anchor: TextAnchor; x: number; y: number };
/** Popover content from Grafito comments or embedded PDF annotations. */
type Bubble = { x: number; y: number; noteIds?: string[]; pdfNote?: PdfNote };
/** Destination phrase or page. */
type Focus = { page: number; exact?: string };
/** Embedded PDF annotation with a rectangle in PDF coordinates. */
type EmbeddedNote = PdfNote & { rect: number[] };

/** A link annotation of the PDF: a place in the document, a named action or a web address. */
type LinkArea = {
  id: string;
  page: number;
  rect: number[];
  dest?: unknown;
  action?: string;
  url?: string;
};
/** An entry of the PDF's own outline (its bookmarks), with its children. */
type OutlineItem = { title: string; dest: unknown; url: string | null; items: OutlineItem[] };
/** Where a link points: a destination of this document, or a page. */
type GoTo = { dest: unknown } | { page: number };

/** Annotation types that are not comments, such as links and form fields. */
const NOT_NOTES = new Set(["Link", "Widget", "Popup"]);
const NO_COMMENTS: DocComment[] = [];

/**
 * Clamp selection to the text layer under the pointer. Anchors cannot span pages, even when the
 * paragraph does.
 */
function anchorInLayer(layer: HTMLElement): TextAnchor | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  try {
    if (!range.intersectsNode(layer)) return null;
    const clipped = range.cloneRange();
    const bounds = document.createRange();
    bounds.selectNodeContents(layer);
    if (clipped.compareBoundaryPoints(Range.START_TO_START, bounds) < 0) {
      clipped.setStart(bounds.startContainer, bounds.startOffset);
    }
    if (clipped.compareBoundaryPoints(Range.END_TO_END, bounds) > 0) {
      clipped.setEnd(bounds.endContainer, bounds.endOffset);
    }
    const exact = clipped.toString();
    if (!exact.trim()) return null;
    const before = document.createRange();
    before.selectNodeContents(layer);
    before.setEnd(clipped.startContainer, clipped.startOffset);
    const start = before.toString().length;
    return anchorAt(
      layer.textContent ?? "",
      Number(layer.dataset.page),
      start,
      start + exact.length,
    );
  } catch {
    return null;
  }
}

export function PdfView({
  url,
  data,
  title,
  links = [],
  targetTitle,
  onLink,
  onOpen,
  focus,
  onFocused,
  search,
  onSearched,
  notes,
  reloadKey = 0,
  signatures,
  tools,
  flush = false,
  printAs = null,
}: PdfViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<{ lib: PdfJs; doc: PDFDocumentProxy; ratio: number } | null>(null);
  const [error, setError] = useState("");
  const [width, setWidth] = useState(0);
  const [composing, setComposing] = useState<Picked | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findHits, setFindHits] = useState<FindHit[]>([]);
  const [findAt, setFindAt] = useState(0);
  const [findDone, setFindDone] = useState("");
  /** Goes up to search the same words again, for another passage. */
  const [findRun, setFindRun] = useState(0);
  /** The passage the search came for, until its place is known. */
  const wanted = useRef<Passage | null>(null);
  /** The match the pages were last taken to: scrolling away from it is not undone. */
  const landed = useRef("");
  const pageTexts = useRef<{ doc: PDFDocumentProxy; texts: string[] } | null>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const menu = useContextMenu();
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const [embedded, setEmbedded] = useState<EmbeddedNote[]>([]);
  const [linkAreas, setLinkAreas] = useState<LinkArea[]>([]);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  /** What is beside the PDF; undefined until someone chooses. */
  const [panel, setPanel] = useState<"pages" | "outline" | null | undefined>(undefined);
  const [narrow, setNarrow] = useState(true);
  const [current, setCurrent] = useState(1);
  /** The viewer's own zoom, a multiple of the width that fits (1 = fit width). */
  const [zoom, setZoom] = useState(1);
  /** The point kept under the pointer (or the middle) while the zoom changes. */
  const zoomAnchor = useRef<{ clientX: number; clientY: number; fx: number; fy: number } | null>(
    null,
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const docId = notes?.docId ?? "";
  const shareId = notes?.shareId;
  const entry = useComments((state) =>
    notes ? state.docs[commentKey(docId, shareId)] : undefined,
  );
  const comments = entry?.comments ?? NO_COMMENTS;
  const storeFocus = useComments((state) =>
    notes && state.focus?.docId === docId ? state.focus : null,
  );
  const setPdfNotes = useComments((state) => state.setPdfNotes);

  // Load comments here if the comments panel has not already loaded them.
  const hasNotes = Boolean(notes);
  const canPick = Boolean(onLink) || hasNotes;
  useEffect(() => {
    if (hasNotes && !useComments.getState().docs[commentKey(docId, shareId)])
      void loadComments(docId, shareId);
  }, [hasNotes, docId, shareId]);

  // The document on screen. A new version of the same file (a stamped signature, a fresh link)
  // loads beside it and replaces it only once it is ready, so the pages never go blank.
  const shownDoc = useRef<PDFDocumentProxy | null>(null);
  useEffect(
    () => () => {
      void shownDoc.current?.loadingTask.destroy();
      shownDoc.current = null;
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    let doc: PDFDocumentProxy | null = null;
    let adopted = false;
    if (!shownDoc.current) {
      setPdf(null);
      setEmbedded([]);
      setLinkAreas([]);
      setOutline([]);
    }
    setError("");
    const started = performance.now();
    void (async () => {
      try {
        const lib = await loadPdfJs();
        const source = reloadKey ? `${url}${url.includes("?") ? "&" : "?"}v=${reloadKey}` : url;
        // PDF.js takes ownership of the bytes it is given: pass a copy.
        doc = await lib.getDocument(
          data
            ? { data: data.slice(), useSystemFonts: true }
            : { url: source, useSystemFonts: true },
        ).promise;
        const first = await doc.getPage(1);
        const base = first.getViewport({ scale: 1 });
        if (cancelled) return;
        const previous = shownDoc.current;
        shownDoc.current = doc;
        adopted = true;
        setPdf({ lib, doc, ratio: base.height / base.width });
        // Pages still drawing the old version stop when they see the new one; let them first.
        if (previous && previous !== doc)
          window.setTimeout(() => void previous.loadingTask.destroy(), 2000);
        void doc
          .getOutline()
          .then((items) => {
            if (!cancelled) setOutline((items ?? []) as OutlineItem[]);
          })
          .catch(() => undefined);
        // Embedded annotations and links from all PDF pages.
        const found: EmbeddedNote[] = [];
        const areas: LinkArea[] = [];
        for (let number = 1; number <= doc.numPages && !cancelled; number += 1) {
          const page = await doc.getPage(number);
          const annotations = (await page.getAnnotations({ intent: "display" })) as Array<{
            id: string;
            subtype: string;
            rect: number[];
            dest?: unknown;
            action?: string;
            url?: string;
            contentsObj?: { str?: string };
            titleObj?: { str?: string };
            modificationDate?: string | null;
          }>;
          for (const item of annotations) {
            if (item.subtype === "Link") {
              const url = safeExternalUrl(item.url) ?? undefined;
              if (item.dest || item.action || url)
                areas.push({
                  id: `${number}-${item.id}`,
                  page: number,
                  rect: item.rect,
                  dest: item.dest,
                  action: item.action,
                  url,
                });
              continue;
            }
            const body = item.contentsObj?.str?.trim();
            if (!body || NOT_NOTES.has(item.subtype)) continue;
            const date = item.modificationDate
              ? lib.PDFDateString.toDateObject(item.modificationDate)
              : null;
            found.push({
              id: `${number}-${item.id}`,
              page: number,
              author: item.titleObj?.str?.trim() ?? "",
              body,
              at: date ? date.getTime() : null,
              rect: item.rect,
            });
          }
        }
        if (!cancelled) {
          setEmbedded(found);
          setLinkAreas(areas);
        }
      } catch (failure) {
        if (cancelled) return;
        const problem = pdfProblem(failure);
        setError(isMissingPart(failure) ? missingPartText() : problem.message);
        reportViewer("pdf", problem.kind, performance.now() - started);
      }
    })();
    return () => {
      cancelled = true;
      // PDF.js 6 closes a document through the task that loaded it. The one on screen is
      // closed when the next one replaces it, or when the viewer goes away.
      if (!adopted) void doc?.loadingTask.destroy();
    };
  }, [url, data, reloadKey]);

  // The comments panel lists annotations without rectangle metadata.
  useEffect(() => {
    if (hasNotes)
      setPdfNotes(
        docId,
        embedded.map(({ rect: _rect, ...note }) => note),
      );
  }, [embedded, hasNotes, docId, setPdfNotes]);

  /** The width the pages have now. What was at the top of the view stays there. */
  const measure = useCallback(() => {
    const element = scrollRef.current;
    const whole = rootRef.current?.clientWidth ?? 0;
    // Hidden (a minimized window): it keeps what it had.
    if (!element || !whole) return;
    const small = whole < NARROW;
    setNarrow(small);
    const next = Math.max(240, Math.floor(element.clientWidth - (small ? 16 : 32)));
    setWidth((before) => {
      const box = pagesRef.current?.getBoundingClientRect();
      if (before !== next && before && box?.height && element.scrollTop > 0) {
        const { left, top } = element.getBoundingClientRect();
        zoomAnchor.current = {
          clientX: left,
          clientY: top,
          fx: (left - box.left) / box.width,
          fy: (top - box.top) / box.height,
        };
      }
      return next;
    });
  }, []);

  // Render pages at available width and rerender on width changes.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    let timer = 0;
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, 120);
    };
    later();
    const observer = new ResizeObserver(later);
    observer.observe(element);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [measure]);

  // The viewer zooms the PDF by itself: Ctrl/⌘ + wheel (a trackpad pinch arrives as one), Safari's
  // gesture events, a two-finger pinch on a touch screen and Ctrl + «+»/«−»/0 with the focus in
  // the viewer. Each is stopped before the browser sees it, so the page of Grafito keeps its
  // zoom; outside the viewer the browser behaves as usual.
  const zoomRef = useRef(zoom);
  useLayoutEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);
  const zoomTo = useCallback(
    (next: (current: number) => number, clientX?: number, clientY?: number) => {
      const scroller = scrollRef.current;
      const pages = pagesRef.current;
      if (scroller && pages) {
        const view = scroller.getBoundingClientRect();
        const x = clientX ?? view.left + view.width / 2;
        const y = clientY ?? view.top + view.height / 2;
        const box = pages.getBoundingClientRect();
        if (box.width > 0 && box.height > 0)
          zoomAnchor.current = {
            clientX: x,
            clientY: y,
            fx: (x - box.left) / box.width,
            fy: (y - box.top) / box.height,
          };
      }
      setZoom((current) => clampZoom(next(current)));
    },
    [],
  );
  const pageWidth = Math.round(width * zoom);

  // Keep the point under the pointer where it was once the pages took their new size.
  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    const scroller = scrollRef.current;
    const pages = pagesRef.current;
    if (!anchor || !scroller || !pages) return;
    const box = pages.getBoundingClientRect();
    scroller.scrollLeft += box.left + anchor.fx * box.width - anchor.clientX;
    scroller.scrollTop += box.top + anchor.fy * box.height - anchor.clientY;
  }, [pageWidth]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      const { deltaY, deltaMode } = event;
      zoomTo((current) => wheelZoom(current, deltaY, deltaMode), event.clientX, event.clientY);
    };
    // Safari reports a trackpad pinch as gesture events instead of Ctrl + wheel.
    type Gesture = Event & { scale: number; clientX: number; clientY: number };
    let gestureFrom = 1;
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      gestureFrom = zoomRef.current;
    };
    const onGestureChange = (event: Event) => {
      event.preventDefault();
      const { scale, clientX, clientY } = event as Gesture;
      zoomTo(() => gestureFrom * scale, clientX, clientY);
    };
    // A two-finger pinch on a touch screen; touch-action keeps the browser from zooming itself.
    let pinch: { distance: number; zoom: number } | null = null;
    const spread = (touches: TouchList) =>
      Math.hypot(
        touches[0]!.clientX - touches[1]!.clientX,
        touches[0]!.clientY - touches[1]!.clientY,
      );
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 2)
        pinch = { distance: spread(event.touches), zoom: zoomRef.current };
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length !== 2) return;
      event.preventDefault();
      const from = pinch;
      const distance = spread(event.touches);
      const [a, b] = [event.touches[0]!, event.touches[1]!];
      zoomTo(
        () => pinchZoom(from.zoom, from.distance, distance),
        (a.clientX + b.clientX) / 2,
        (a.clientY + b.clientY) / 2,
      );
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (event.touches.length < 2) pinch = null;
    };
    const active = { passive: false } as const;
    root.addEventListener("wheel", onWheel, active);
    root.addEventListener("gesturestart", onGestureStart, active);
    root.addEventListener("gesturechange", onGestureChange, active);
    root.addEventListener("touchstart", onTouchStart, { passive: true });
    root.addEventListener("touchmove", onTouchMove, active);
    root.addEventListener("touchend", onTouchEnd);
    root.addEventListener("touchcancel", onTouchEnd);
    return () => {
      root.removeEventListener("wheel", onWheel);
      root.removeEventListener("gesturestart", onGestureStart);
      root.removeEventListener("gesturechange", onGestureChange);
      root.removeEventListener("touchstart", onTouchStart);
      root.removeEventListener("touchmove", onTouchMove);
      root.removeEventListener("touchend", onTouchEnd);
      root.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [error, zoomTo]);

  const onZoomKey = (event: React.KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key;
    if (key === "+" || key === "=") zoomTo((current) => stepZoom(current, 1));
    else if (key === "-" || key === "_") zoomTo((current) => stepZoom(current, -1));
    else if (key === "0") zoomTo(() => 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  /**
   * Follow an internal link or an outline entry: scroll to its page and, when the destination
   * carries coordinates, to that place on the page.
   */
  const goTo = useCallback(async (where: GoTo) => {
    const doc = shownDoc.current;
    const scroller = scrollRef.current;
    if (!doc || !scroller) return;
    const target =
      "page" in where ? { page: where.page, x: null, y: null } : await resolveDest(doc, where.dest);
    if (!target) return;
    const element = scroller.querySelector<HTMLElement>(`[data-pdf-page="${target.page}"]`);
    if (!element) return;
    let dx = 0;
    let dy = 0;
    if (target.x !== null || target.y !== null) {
      try {
        const page = await doc.getPage(target.page);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: element.offsetWidth / base.width });
        const [left, , , top] = viewport.viewBox as [number, number, number, number];
        const point = viewport.convertToViewportPoint(target.x ?? left, target.y ?? top);
        dx = point[0]!;
        dy = point[1]!;
      } catch {
        // The page could not be read: its top will do.
      }
    }
    const view = scroller.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    scroller.scrollTo({
      top: Math.max(0, box.top - view.top + scroller.scrollTop + dy - 8),
      left:
        target.x === null
          ? scroller.scrollLeft
          : Math.max(0, box.left - view.left + scroller.scrollLeft + dx - 8),
    });
  }, []);

  // The page being read: the last one that starts above a third of the view.
  const readPage = useCallback(() => {
    const scroller = scrollRef.current;
    const pages = pagesRef.current?.children;
    if (!scroller || !pages?.length) return;
    const line = scroller.getBoundingClientRect().top + scroller.clientHeight / 3;
    let low = 0;
    let high = pages.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (pages[middle]!.getBoundingClientRect().top <= line) low = middle;
      else high = middle - 1;
    }
    // At the end the last page counts as read, however short it is.
    const end =
      scroller.scrollTop > 0 &&
      scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
    setCurrent(end ? pages.length : low + 1);
  }, []);
  const reading = useRef(0);
  const onScroll = () => {
    if (reading.current) return;
    reading.current = requestAnimationFrame(() => {
      reading.current = 0;
      readPage();
    });
  };
  useEffect(() => () => cancelAnimationFrame(reading.current), []);
  useEffect(readPage, [readPage, pdf, pageWidth]);

  usePrinter(printAs ?? "", pdf && printAs ? () => printPdfDocument(pdf.doc, title) : null);

  // Ctrl+F opens PDF search unless focus belongs to another input or dialog.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (error) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "f") return;
      const target = event.target instanceof Element ? event.target : null;
      const field = target?.closest("input, textarea, [contenteditable='true']");
      if (field && !scrollRef.current?.contains(field) && field !== findInput.current) return;
      event.preventDefault();
      setFindOpen(true);
      queueMicrotask(() => findInput.current?.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [error]);

  useEffect(() => {
    if (findOpen) findInput.current?.focus();
  }, [findOpen]);

  // Esc closes search before the viewer unless composing a comment.
  useEffect(() => {
    if (!findOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-ui='pdf-note'], [data-ui='pdf-bubble']")) return;
      event.preventDefault();
      event.stopPropagation();
      setFindOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [findOpen]);

  // Opened from the search: its own search opens with the phrase, at the passage picked there.
  useEffect(() => {
    if (!search || (search.passage.page && !pdf)) return;
    const page = search.passage.page;
    if (page && pdf && page <= pdf.doc.numPages) {
      void goTo({ page });
      // A scan has no selectable text layer. The page is the most precise destination.
      if (search.passage.ocr) {
        wanted.current = null;
        setFindOpen(false);
        onSearched?.();
        return;
      }
    }
    wanted.current = search.passage;
    setFindOpen(true);
    setFindQuery(search.query);
    setFindRun((run) => run + 1);
    onSearched?.();
  }, [search, onSearched, pdf, goTo]);

  useEffect(() => {
    const needle = findQuery.trim().toLowerCase();
    landed.current = "";
    setFindHits([]);
    setFindAt(0);
    if (!findOpen || !pdf || !needle) {
      setFindDone(needle);
      return;
    }
    setFindDone("");
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const { doc } = pdf;
        if (pageTexts.current?.doc !== doc) pageTexts.current = { doc, texts: [] };
        const { texts } = pageTexts.current;
        const passage = wanted.current;
        const hits: FindHit[] = [];
        let best = { at: 0, score: -1, whole: !passage };
        let shown = false;
        const target = passage?.page && passage.page <= doc.numPages ? passage.page : null;
        for (let page = target ?? 1; page <= (target ?? doc.numPages); page += 1) {
          texts[page] ??= pagePlainText(
            (await doc.getPage(page).then((item) => item.getTextContent())).items,
          );
          if (cancelled) return;
          const text = texts[page]!;
          for (const span of phraseSpans(text, needle)) {
            if (passage && !best.whole) {
              const { score, whole } = passageScore(text, span.start, passage);
              if (score > best.score) best = { at: hits.length, score, whole };
            }
            hits.push({ page, ...span });
          }
          // Go to it as soon as it is known; the pages after it only change the count.
          if (!shown && best.whole && hits.length > 0) {
            shown = true;
            setFindHits([...hits]);
            setFindAt(best.at);
          }
        }
        wanted.current = null;
        setFindHits(hits);
        if (!shown) setFindAt(best.at);
        setFindDone(needle);
      })().catch(() => undefined);
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [findOpen, findQuery, findRun, pdf]);

  const findByPage = useMemo(() => {
    const map = new Map<number, { query: string; hits: FindMark[] }>();
    if (!findOpen) return map;
    const query = findQuery.trim();
    const lists = new Map<number, FindMark[]>();
    findHits.forEach((hit, index) => {
      const list = lists.get(hit.page) ?? [];
      list.push({ current: index === findAt });
      lists.set(hit.page, list);
    });
    for (const [page, hits] of lists) map.set(page, { query, hits });
    return map;
  }, [findOpen, findQuery, findHits, findAt]);

  const stepFind = (delta: number) => {
    if (findHits.length === 0) return;
    landed.current = "";
    // The only one there is: back to it.
    if (findHits.length === 1) setFindHits([...findHits]);
    setFindAt((current) => (current + delta + findHits.length) % findHits.length);
  };

  useEffect(() => {
    if (!findOpen) return;
    const hit = findHits[findAt];
    // The page itself goes to the match once drawn (`land`), and may have done it already.
    if (!hit || landed.current) return;
    scrollRef.current
      ?.querySelector(`[data-page="${hit.page}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [findOpen, findHits, findAt]);

  /** Take the pages to the current match, its place on the screen given: a third from the top. */
  const land = useCallback((match: string, place: DOMRect) => {
    const scroller = scrollRef.current;
    if (!scroller || landed.current === match) return;
    landed.current = match;
    const view = scroller.getBoundingClientRect();
    const seen = place.left >= view.left && place.right <= view.right;
    scroller.scrollTo({
      top: scroller.scrollTop + place.top - view.top - view.height / 3,
      left: seen ? scroller.scrollLeft : scroller.scrollLeft + place.left - view.left - 24,
    });
  }, []);

  /** Viewport point converted to scroll-content coordinates. */
  const toScroller = useCallback((clientX: number, clientY: number) => {
    const scroller = scrollRef.current;
    if (!scroller) return { x: 0, y: 0 };
    const frame = scroller.getBoundingClientRect();
    return {
      x: clientX - frame.left + scroller.scrollLeft,
      y: clientY - frame.top + scroller.scrollTop + 8,
    };
  }, []);

  const active: Focus | null = storeFocus ?? focus ?? null;
  const focused = useCallback(() => {
    if (useComments.getState().focus) useComments.setState({ focus: null });
    onFocused?.();
  }, [onFocused]);

  const anchored = useMemo(() => comments.filter((comment) => comment.anchor), [comments]);

  const pageCount = pdf?.doc.numPages ?? 0;
  const usual = !narrow && pageCount > 1 && !pagesClosed() ? "pages" : null;
  const wantedPanel = panel === undefined ? usual : panel;
  const shownPanel = wantedPanel === "outline" && outline.length === 0 ? null : wantedPanel;
  // The pages take their new width along with the panel, not a moment later.
  useLayoutEffect(measure, [measure, shownPanel]);
  const choosePanel = (next: "pages" | "outline") => {
    const value = shownPanel === next ? null : next;
    setPanel(value);
    if (narrow || next !== "pages") return;
    try {
      localStorage.setItem(PAGES_KEY, value ? "open" : "closed");
    } catch {
      // Without storage it is only for this PDF.
    }
  };
  /** Over the PDF, it goes away once it was used. */
  const picked = () => {
    if (narrow) setPanel(null);
  };

  if (error)
    return (
      <p data-ui="pdf-error" className="text-sm text-danger">
        {t(error)}
      </p>
    );

  const bubbleNotes = bubble?.noteIds
    ? comments.filter((comment) => bubble.noteIds!.includes(comment.id))
    : [];
  const when = (ms: number) =>
    new Intl.DateTimeFormat(intl(), {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ms));
  const needle = findQuery.trim().toLowerCase();
  const findSettled = findDone === needle;

  const onPdfMenu = (event: React.MouseEvent) => {
    if (!canPick) return;
    const target = event.target instanceof Element ? event.target : null;
    const layer = target?.closest<HTMLElement>("[data-text-layer]");
    if (!layer || !scrollRef.current?.contains(layer)) return;
    const anchor = anchorInLayer(layer);
    if (!anchor) return;
    const at = toScroller(event.clientX, event.clientY);
    const items: ContextItem[] = [];
    if (notes)
      items.push({ label: t("Nota"), onClick: () => setComposing({ anchor, x: at.x, y: at.y }) });
    if (onLink) {
      items.push({
        label: t("Vincular"),
        onClick: () => {
          onLink(anchor);
          window.getSelection()?.removeAllRanges();
        },
      });
    }
    if (items.length > 0) menu.open(event, items);
  };

  return (
    <div
      ref={rootRef}
      data-ui="pdf"
      data-zoom={zoom}
      aria-label={title}
      // Focusable, so Ctrl + «+»/«−» zoom the PDF once the viewer was clicked.
      tabIndex={-1}
      onKeyDown={onZoomKey}
      style={{ touchAction: "pan-x pan-y" }}
      className={`flex h-full flex-col overflow-hidden bg-inset outline-none ${flush ? "min-h-0" : "min-h-[60vh] rounded-md border border-line"}`}
    >
      <div data-ui="pdf-toolbar" className="@container shrink-0 border-b border-line bg-surface">
        <div className="flex items-center gap-0.5 px-1.5 py-1 compact:py-0.5">
          {pageCount > 1 ? (
            <button
              type="button"
              aria-label={t("Páginas")}
              title={t("Páginas")}
              aria-pressed={shownPanel === "pages"}
              onClick={() => choosePanel("pages")}
              className={`grid size-8 shrink-0 place-items-center rounded-md hover:bg-elevated hover:text-fg ${shownPanel === "pages" ? "bg-elevated text-fg" : "text-muted"}`}
            >
              <Files className="size-4" />
            </button>
          ) : null}
          {outline.length > 0 ? (
            <button
              type="button"
              aria-label={t("Índice")}
              title={t("Índice")}
              aria-pressed={shownPanel === "outline"}
              onClick={() => choosePanel("outline")}
              className={`grid size-8 shrink-0 place-items-center rounded-md hover:bg-elevated hover:text-fg ${shownPanel === "outline" ? "bg-elevated text-fg" : "text-muted"}`}
            >
              <ListTree className="size-4" />
            </button>
          ) : null}
          {pageCount > 0 ? (
            <span data-ui="pdf-page" className="shrink-0 px-1 text-xs text-muted tabular-nums">
              {current} / {pageCount}
            </span>
          ) : null}
          <div className="flex min-w-0 flex-1 items-center">{tools}</div>
          <button
            type="button"
            aria-label={t("Buscar en el PDF")}
            title={t("Buscar en el PDF")}
            aria-pressed={findOpen}
            onClick={() => setFindOpen((open) => !open)}
            className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <Search className="size-4" />
          </button>
          <button
            type="button"
            aria-label={t("Alejar")}
            title={t("Alejar")}
            onClick={() => zoomTo((current) => stepZoom(current, -1))}
            className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <ZoomOut className="size-4" />
          </button>
          <span
            data-ui="pdf-zoom"
            aria-live="polite"
            className="w-12 shrink-0 text-center text-xs text-muted tabular-nums compact:hidden"
          >
            {zoomPercent(zoom)}%
          </span>
          <button
            type="button"
            aria-label={t("Acercar")}
            title={t("Acercar")}
            onClick={() => zoomTo((current) => stepZoom(current, 1))}
            className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <ZoomIn className="size-4" />
          </button>
          <button
            type="button"
            aria-label={t("Ajustar al ancho")}
            title={t("Ajustar al ancho")}
            disabled={zoom === 1}
            onClick={() => zoomTo(() => 1)}
            className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-40"
          >
            <Maximize2 className="size-4" />
          </button>
        </div>
      </div>
      {findOpen ? (
        <form
          data-ui="pdf-find"
          className="flex shrink-0 items-center gap-1.5 border-b border-line bg-surface px-2 py-1.5"
          onSubmit={(event) => event.preventDefault()}
        >
          <input
            ref={findInput}
            value={findQuery}
            onChange={(event) => {
              wanted.current = null;
              setFindQuery(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              stepFind(event.shiftKey ? -1 : 1);
            }}
            placeholder={t("Buscar en el PDF")}
            aria-label={t("Buscar en el PDF")}
            className="h-8 min-w-0 flex-1 bg-transparent px-1 text-sm text-fg outline-none placeholder:text-faint"
          />
          <span className="shrink-0 text-xs text-muted">
            {needle && findSettled
              ? findHits.length > 0
                ? t("{n} de {total}", { n: findAt + 1, total: findHits.length })
                : t("Sin resultados")
              : ""}
          </span>
          <button
            type="button"
            aria-label={t("Anterior")}
            disabled={findHits.length === 0}
            onClick={() => stepFind(-1)}
            className="grid size-8 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-40"
          >
            <ChevronUp className="size-4" />
          </button>
          <button
            type="button"
            aria-label={t("Siguiente")}
            disabled={findHits.length === 0}
            onClick={() => stepFind(1)}
            className="grid size-8 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-40"
          >
            <ChevronDown className="size-4" />
          </button>
          <button
            type="button"
            aria-label={t("Cerrar")}
            onClick={() => setFindOpen(false)}
            className="grid size-8 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <X className="size-4" />
          </button>
        </form>
      ) : null}
      <div className="relative flex min-h-0 flex-1">
        {shownPanel && pdf ? (
          <nav
            data-ui={shownPanel === "pages" ? "pdf-pages" : "pdf-outline"}
            aria-label={shownPanel === "pages" ? t("Páginas") : t("Índice")}
            className={`relative shrink-0 overflow-y-auto border-r border-line bg-surface text-sm ${shownPanel === "pages" ? "w-36" : "w-56 py-1"} ${narrow ? "!absolute inset-y-0 left-0 z-30 shadow-2xl" : ""}`}
          >
            {shownPanel === "pages" ? (
              <PdfPages
                doc={pdf.doc}
                ratio={pdf.ratio}
                current={current}
                onPick={(page) => {
                  void goTo({ page });
                  picked();
                }}
              />
            ) : (
              <OutlineList
                items={outline}
                depth={0}
                onGoTo={(dest) => {
                  void goTo({ dest });
                  picked();
                }}
              />
            )}
          </nav>
        ) : null}
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className={`relative min-h-0 min-w-0 flex-1 overflow-auto ${narrow ? "p-2" : "p-4"}`}
          onMouseDown={(event) => {
            if (bubble && !(event.target as HTMLElement).closest("[data-ui='pdf-bubble']"))
              setBubble(null);
          }}
          onContextMenu={onPdfMenu}
        >
          {!pdf || width === 0 ? (
            <p className="text-sm text-faint">{t("Cargando…")}</p>
          ) : (
            <div
              ref={pagesRef}
              className={`mx-auto flex flex-col items-center ${narrow ? "gap-2" : "gap-4"}`}
              style={{ width: pageWidth }}
            >
              {Array.from({ length: pdf.doc.numPages }, (_, index) => (
                <PdfPage
                  key={index + 1}
                  lib={pdf.lib}
                  doc={pdf.doc}
                  number={index + 1}
                  width={pageWidth}
                  ratio={pdf.ratio}
                  links={links.filter((link) => link.anchor?.page === index + 1)}
                  notes={anchored.filter((comment) => comment.anchor!.page === index + 1)}
                  embedded={embedded.filter((note) => note.page === index + 1)}
                  linkAreas={linkAreas.filter((area) => area.page === index + 1)}
                  onGoTo={(where) => void goTo(where)}
                  targetTitle={targetTitle}
                  onOpen={onOpen}
                  onBubble={(next, clientX, clientY) =>
                    setBubble({ ...next, ...toScroller(clientX, clientY) })
                  }
                  focus={active?.page === index + 1 ? active : null}
                  onFocused={focused}
                  find={findByPage.get(index + 1)}
                  onFindPlace={land}
                  signatures={signatures}
                />
              ))}
            </div>
          )}
          {composing && notes ? (
            <NoteComposer
              key={`${composing.x}:${composing.y}:${composing.anchor.page}:${composing.anchor.exact}`}
              at={composing}
              scroller={scrollRef.current}
              onCancel={() => setComposing(null)}
              onSave={async (body) => {
                const failed = await sendComment(
                  notes.docId,
                  notes.shareId,
                  body,
                  composing.anchor,
                );
                if (!failed) {
                  window.getSelection()?.removeAllRanges();
                  setComposing(null);
                }
                return failed;
              }}
            />
          ) : null}
          {bubble ? (
            <Bubble
              at={bubble}
              scroller={scrollRef.current}
              data-ui="pdf-bubble"
              className="absolute z-20 w-72 max-w-[calc(100%-1rem)] space-y-2 overflow-y-auto rounded-lg border border-line bg-surface p-2.5 shadow-2xl"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setBubble(null);
                }
              }}
            >
              {bubble.pdfNote ? (
                <div>
                  <div className="flex items-center gap-2 text-xs">
                    <span className="min-w-0 flex-1 truncate font-medium text-fg">
                      {bubble.pdfNote.author || t("Sin autor")}
                    </span>
                    {bubble.pdfNote.at ? (
                      <span className="shrink-0 text-faint">{when(bubble.pdfNote.at)}</span>
                    ) : null}
                  </div>
                  <p className="mt-1 max-h-60 overflow-y-auto text-sm whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
                    {bubble.pdfNote.body}
                  </p>
                  <p className="mt-1.5 text-xs text-faint">{t("Nota que trae el PDF")}</p>
                </div>
              ) : (
                bubbleNotes.map((comment) => (
                  <div key={comment.id} className="group">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="min-w-0 flex-1 truncate font-medium text-fg">
                        {comment.author}
                      </span>
                      <span className="shrink-0 text-faint">{when(comment.at)}</span>
                      {notes && (comment.mine || entry?.isOwner) ? (
                        <button
                          type="button"
                          aria-label={t("Borrar nota")}
                          title={t("Borrar nota")}
                          onClick={() => {
                            void deleteComment(notes.docId, notes.shareId, comment.id);
                            if (bubbleNotes.length === 1) setBubble(null);
                          }}
                          className="grid size-6 shrink-0 place-items-center rounded text-faint hover:text-danger"
                        >
                          <X className="size-3.5" />
                        </button>
                      ) : null}
                    </div>
                    <p className="mt-1 max-h-60 overflow-y-auto text-sm whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
                      {comment.body}
                    </p>
                  </div>
                ))
              )}
            </Bubble>
          ) : null}
        </div>
      </div>
      {menu.element}
    </div>
  );
}

/** The PDF's outline: each entry goes to its place in the document or opens its address. */
function OutlineList({
  items,
  depth,
  onGoTo,
}: {
  items: OutlineItem[];
  depth: number;
  onGoTo: (dest: unknown) => void;
}) {
  return (
    <ul>
      {items.map((item, index) => {
        const url = safeExternalUrl(item.url);
        return (
          <li key={`${index}-${item.title}`}>
            {url ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                style={{ paddingLeft: 8 + depth * 12 }}
                className="block truncate py-1 pr-2 text-muted hover:bg-elevated hover:text-fg"
              >
                {item.title}
              </a>
            ) : (
              <button
                type="button"
                disabled={!item.dest}
                onClick={() => onGoTo(item.dest)}
                style={{ paddingLeft: 8 + depth * 12 }}
                className="block w-full truncate py-1 pr-2 text-left text-fg hover:bg-elevated disabled:text-faint"
              >
                {item.title}
              </button>
            )}
            {item.items?.length ? (
              <OutlineList items={item.items} depth={depth + 1} onGoTo={onGoTo} />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** Keep the popover visible, flipping its side near viewport edges. */
function useAnchoredStyle<T extends HTMLElement>(
  at: { x: number; y: number },
  prefer: "left" | "center",
  scroller: HTMLDivElement | null,
) {
  const ref = useRef<T>(null);
  const place = useCallback(
    (width: number, height: number) => {
      if (!scroller)
        return {
          left: at.x,
          top: at.y,
          maxHeight: undefined as number | undefined,
          maxWidth: undefined as number | undefined,
        };
      const maxHeight = Math.max(96, scroller.clientHeight - 16);
      const maxWidth = Math.max(96, scroller.clientWidth - 16);
      const box = placePopup({
        x: at.x,
        y: at.y,
        width: Math.min(width, maxWidth),
        height: Math.min(height, maxHeight),
        viewLeft: scroller.scrollLeft,
        viewTop: scroller.scrollTop,
        viewWidth: scroller.clientWidth,
        viewHeight: scroller.clientHeight,
        prefer,
      });
      return { left: box.left, top: box.top, maxHeight, maxWidth };
    },
    [at.x, at.y, prefer, scroller],
  );
  const [style, setStyle] = useState(() => place(288, prefer === "left" ? 220 : 140));
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const next = place(node.offsetWidth, node.offsetHeight);
    setStyle((current) =>
      current.left === next.left &&
      current.top === next.top &&
      current.maxHeight === next.maxHeight &&
      current.maxWidth === next.maxWidth
        ? current
        : next,
    );
  }, [place]);
  return { ref, style };
}

function Bubble({
  at,
  scroller,
  className,
  children,
  ...rest
}: {
  at: { x: number; y: number };
  scroller: HTMLDivElement | null;
  className: string;
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLDivElement>) {
  const { ref, style } = useAnchoredStyle<HTMLDivElement>(at, "center", scroller);
  return (
    <div ref={ref} style={style} className={className} {...rest}>
      {children}
    </div>
  );
}

function NoteComposer({
  at,
  scroller,
  onCancel,
  onSave,
}: {
  at: Picked;
  scroller: HTMLDivElement | null;
  onCancel: () => void;
  onSave: (body: string) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    const body = draft.trim();
    if (!body || saving) return;
    setSaving(true);
    setError("");
    const failed = await onSave(body);
    if (failed) {
      setError(failed);
      setSaving(false);
    }
  };
  const { ref, style } = useAnchoredStyle<HTMLFormElement>(at, "left", scroller);
  return (
    <form
      ref={ref}
      data-ui="pdf-note"
      style={style}
      className="absolute z-20 w-72 max-w-[calc(100%-1rem)] space-y-2 overflow-y-auto rounded-lg border border-line bg-surface p-2.5 shadow-2xl"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="line-clamp-2 border-l-2 border-yellow-400 pl-2 text-xs text-muted">
        {at.anchor.exact}
      </p>
      <textarea
        autoFocus
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            // Close only the comment, not the viewer or modal.
            event.stopPropagation();
            onCancel();
          }
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void save();
          }
        }}
        rows={3}
        maxLength={4000}
        aria-label={t("Escribe una nota")}
        placeholder={t("Escribe una nota…")}
        className="w-full resize-y rounded-md border border-line bg-inset px-2 py-1.5 text-sm text-fg outline-none placeholder:text-faint"
      />
      {error ? <p className="text-xs text-danger">{t(error)}</p> : null}
      <div className="flex justify-end gap-1.5">
        <button
          type="button"
          onClick={onCancel}
          className="h-8 rounded-md px-2.5 text-xs text-muted hover:bg-elevated hover:text-fg"
        >
          {t("Cancelar")}
        </button>
        <button
          type="submit"
          disabled={!draft.trim() || saving}
          className="h-8 rounded-md bg-accent px-2.5 text-xs font-medium text-accent-fg disabled:opacity-40"
        >
          {t("Guardar nota")}
        </button>
      </div>
    </form>
  );
}

/** A range's rectangles as fractions of the page's frame. */
function fractions(range: Range, frame: DOMRect): Rect[] {
  if (frame.width === 0 || frame.height === 0) return [];
  return [...range.getClientRects()].map((rect) => ({
    x: (rect.left - frame.left) / frame.width,
    y: (rect.top - frame.top) / frame.height,
    width: rect.width / frame.width,
    height: rect.height / frame.height,
  }));
}

/** Convert the text layer's half-open character interval into a DOM Range. */
function rangeAt(root: HTMLElement, start: number, end: number): Range | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (!started && start < offset + length) {
      range.setStart(node, start - offset);
      started = true;
    }
    if (started && end <= offset + length) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset += length;
  }
  return null;
}

/** Phrase key groups comments attached to the same phrase. */
function anchorKey(anchor: TextAnchor): string {
  return `note#${anchor.page}:${anchor.prefix}\u0000${anchor.exact}\u0000${anchor.suffix}`;
}

function PdfPage({
  lib,
  doc,
  number,
  width,
  ratio,
  links,
  notes,
  embedded,
  linkAreas,
  onGoTo,
  targetTitle,
  onOpen,
  onBubble,
  focus,
  onFocused,
  find,
  onFindPlace,
  signatures,
}: {
  lib: PdfJs;
  doc: PDFDocumentProxy;
  number: number;
  width: number;
  ratio: number;
  links: ManualLink[];
  notes: DocComment[];
  embedded: EmbeddedNote[];
  linkAreas: LinkArea[];
  onGoTo: (where: GoTo) => void;
  targetTitle?: (id: string) => string | undefined;
  onOpen?: (targetId: string) => void;
  onBubble: (bubble: Omit<Bubble, "x" | "y">, clientX: number, clientY: number) => void;
  focus: Focus | null;
  onFocused?: () => void;
  /** Search matches on this page. */
  find?: { query: string; hits: FindMark[] };
  /** Where the current match of this page is on the screen. */
  onFindPlace: (match: string, place: DOMRect) => void;
  signatures?: PdfSignLayer;
}) {
  const pageRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [draft, setDraft] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [near, setNear] = useState(false);
  /**
   * The document and width this page's canvas and text show; a newer version or a new zoom is
   * drawn off screen first, while the old picture stretches to the new size.
   */
  const drawn = useRef<{ doc: PDFDocumentProxy; width: number } | null>(null);
  /** The page's width in PDF points, to keep the text layer in step while a zoom redraws. */
  const pointWidth = useRef(0);
  /** Height over width of this page, known once it was drawn; the first page's until then. */
  const [pageRatio, setPageRatio] = useState(ratio);
  const size = { width, height: Math.floor(width * pageRatio) };
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const [ready, setReady] = useState(false);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [found, setFound] = useState<{ current: boolean; rects: Rect[] }[]>([]);
  const [flash, setFlash] = useState<string | null>(null);
  const [hover, setHover] = useState<Mark | null>(null);

  useEffect(() => {
    const element = pageRef.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const inView = entries.some((entry) => entry.isIntersecting);
        setNear(inView);
        if (inView) setVisible(true);
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Render requested destination pages even when far from the viewport.
  useEffect(() => {
    if (focus) {
      setVisible(true);
      pageRef.current?.scrollIntoView({ block: "start" });
    }
  }, [focus]);

  // Draw the page once it comes near the viewport. A new version of the document (a stamped
  // signature) is drawn off screen and copied over in one step, so the page never flashes; a
  // page far from the viewport keeps its old picture until it comes back.
  // The selectable text follows a new zoom at once; the canvas catches up when redrawn.
  useLayoutEffect(() => {
    if (pointWidth.current > 0)
      textRef.current?.style.setProperty(
        "--total-scale-factor",
        String(width / pointWidth.current),
      );
  }, [width]);

  useEffect(() => {
    if (!visible) return;
    const shown = drawn.current;
    if (shown?.doc === doc && shown.width === width) return;
    if (shown && !near) return;
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    void (async () => {
      try {
        // A zoom in progress sends many widths: redraw once it rests.
        if (shown?.doc === doc) await new Promise((done) => window.setTimeout(done, 160));
        if (cancelled) return;
        const page = await doc.getPage(number);
        const points = page.getViewport({ scale: 1 }).width;
        const scale = width / points;
        const next = page.getViewport({ scale });
        if (cancelled) return;
        const canvas = canvasRef.current;
        const layer = textRef.current;
        if (!canvas || !layer) return;
        const dpr = canvasScale(next.width, next.height, window.devicePixelRatio || 1);
        const buffer = document.createElement("canvas");
        buffer.width = Math.floor(next.width * dpr);
        buffer.height = Math.floor(next.height * dpr);
        const render = page.render({
          canvas: buffer,
          viewport: next,
          transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
        });
        task = render;
        const fresh = document.createElement("div");
        fresh.style.setProperty("--total-scale-factor", String(scale));
        const text = new lib.TextLayer({
          textContentSource: await page.getTextContent(),
          container: fresh,
          viewport: next,
        });
        const [painted] = await Promise.all([
          render.promise.then(
            () => true,
            () => false,
          ),
          text.render(),
        ]);
        if (cancelled) return;
        if (painted) {
          canvas.width = buffer.width;
          canvas.height = buffer.height;
          canvas.getContext("2d")?.drawImage(buffer, 0, 0);
        }
        layer.style.cssText = fresh.style.cssText;
        layer.replaceChildren(...fresh.childNodes);
        drawn.current = { doc, width };
        pointWidth.current = points;
        setPageRatio(next.height / next.width);
        setViewport(next);
        setReady(true);
      } catch {
        // The document was replaced or closed while this page was drawing.
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [visible, near, doc, lib, number, width]);

  // Locate this page's linked and commented phrases in the current text.
  const place = useCallback(() => {
    const page = pageRef.current;
    const layer = textRef.current;
    if (!page || !layer) return;
    const text = layer.textContent ?? "";
    const frame = page.getBoundingClientRect();
    const rectsOf = (anchor: TextAnchor): Rect[] | null => {
      const found = locate(text, anchor);
      const range = found ? rangeAt(layer, found.start, found.end) : null;
      if (!range) return null;
      return fractions(range, frame);
    };
    const next: Mark[] = [];
    for (const link of links) {
      if (!link.anchor) continue;
      const rects = rectsOf(link.anchor);
      if (rects)
        next.push({ key: linkKey(link), exact: link.anchor.exact, targetId: link.targetId, rects });
    }
    const byAnchor = new Map<string, Mark>();
    for (const note of notes) {
      const key = anchorKey(note.anchor!);
      const known = byAnchor.get(key);
      if (known) {
        known.noteIds!.push(note.id);
        continue;
      }
      const rects = rectsOf(note.anchor!);
      if (!rects) continue;
      const mark: Mark = { key, exact: note.anchor!.exact, noteIds: [note.id], rects };
      byAnchor.set(key, mark);
      next.push(mark);
    }
    setMarks(next);
  }, [links, notes]);

  useEffect(() => {
    if (ready) place();
  }, [ready, place]);

  // Highlight search matches. The page is scrolled to even if highlighting fails.
  useEffect(() => {
    if (!ready || !find?.hits.length || !find.query) {
      setFound([]);
      return;
    }
    const page = pageRef.current;
    const layer = textRef.current;
    if (!page || !layer) return;
    const frame = page.getBoundingClientRect();
    // The layer leaves out the new lines of the page's text, so the same matches are counted
    // in it again instead of trusting their positions.
    const places = phraseSpans(layer.textContent ?? "", find.query);
    const next: { current: boolean; rects: Rect[] }[] = [];
    find.hits.forEach((hit, index) => {
      const place = places[index];
      const range = place ? rangeAt(layer, place.start, place.end) : null;
      if (!range) return;
      next.push({ current: hit.current, rects: fractions(range, frame) });
      if (hit.current) onFindPlace(`${number}:${index}`, range.getBoundingClientRect());
    });
    setFound(next);
  }, [ready, find, number, onFindPlace]);

  useEffect(() => {
    if (!ready || !focus) return;
    const mark = focus.exact ? marks.find((item) => item.exact === focus.exact) : undefined;
    if (mark?.rects[0]) {
      const top = mark.rects[0].y * (pageRef.current?.offsetHeight ?? 0);
      pageRef.current?.parentElement?.parentElement?.scrollBy({
        top: top - 80,
        behavior: "smooth",
      });
      setFlash(mark.key);
      window.setTimeout(() => setFlash(null), 1600);
    }
    onFocused?.();
  }, [ready, focus, marks, onFocused]);

  const hit = (event: React.MouseEvent): Mark | null => {
    const frame = pageRef.current?.getBoundingClientRect();
    if (!frame) return null;
    if (frame.width === 0 || frame.height === 0) return null;
    const x = (event.clientX - frame.left) / frame.width;
    const y = (event.clientY - frame.top) / frame.height;
    const found = marks.filter((mark) =>
      mark.rects.some(
        (rect) =>
          x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height,
      ),
    );
    // Links respond only when target navigation is available.
    return (
      found.find((mark) => mark.noteIds) ??
      (onOpen ? (found.find((mark) => mark.targetId) ?? null) : null)
    );
  };

  /** A rectangle in PDF coordinates as fractions of the page, the way the page is shown. */
  const onPage = (rect: number[]): Rect | null => {
    if (!viewport || rect.length < 4) return null;
    const [px1, py1, px2, py2] = rect as [number, number, number, number];
    const [x1, y1] = viewport.convertToViewportPoint(px1, py1) as [number, number];
    const [x2, y2] = viewport.convertToViewportPoint(px2, py2) as [number, number];
    return {
      x: Math.min(x1, x2) / viewport.width,
      y: Math.min(y1, y2) / viewport.height,
      width: Math.abs(x2 - x1) / viewport.width,
      height: Math.abs(y2 - y1) / viewport.height,
    };
  };
  /** Embedded PDF annotations positioned over their page rectangles. */
  const badges = embedded.flatMap((note) => {
    const at = onPage(note.rect);
    return at ? [{ note, left: at.x, top: at.y }] : [];
  });
  /** The PDF's own links: to a place in the document, a page, or a web address. */
  const areas = linkAreas.flatMap((area) => {
    const at = onPage(area.rect);
    return at && at.width > 0 && at.height > 0 ? [{ area, at }] : [];
  });

  const placing = Boolean(signatures?.placing);
  const fraction = (event: React.PointerEvent) => {
    const frame = pageRef.current?.getBoundingClientRect();
    if (!frame || frame.width === 0 || frame.height === 0) return null;
    return {
      x: Math.min(1, Math.max(0, (event.clientX - frame.left) / frame.width)),
      y: Math.min(1, Math.max(0, (event.clientY - frame.top) / frame.height)),
    };
  };
  const pageBoxes = signatures?.boxes.filter((box) => box.page === number) ?? [];

  return (
    <div
      ref={pageRef}
      data-page={number}
      data-pdf-page={number}
      style={{ width: size.width, height: size.height }}
      title={
        hover ? (hover.targetId ? (targetTitle?.(hover.targetId) ?? "") : t("Ver nota")) : undefined
      }
      className={`relative shrink-0 bg-white shadow-md ${hover ? "pdf-link-hover" : ""} ${placing ? "cursor-crosshair select-none" : ""}`}
      onMouseMove={(event) => {
        if (placing) return;
        const next = hit(event);
        if (next?.key !== hover?.key) setHover(next);
      }}
      onMouseLeave={() => setHover(null)}
      onClick={(event) => {
        if (placing || !window.getSelection()?.isCollapsed) return;
        const mark = hit(event);
        if (mark?.noteIds) onBubble({ noteIds: mark.noteIds }, event.clientX, event.clientY);
        else if (mark?.targetId && onOpen) onOpen(mark.targetId);
      }}
      onPointerDown={
        placing
          ? (event) => {
              if ((event.target as HTMLElement).closest("button")) return;
              const point = fraction(event);
              if (!point) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = point;
              setDraft({ x: point.x, y: point.y, w: 0, h: 0 });
            }
          : undefined
      }
      onPointerMove={
        placing
          ? (event) => {
              const start = drag.current;
              const point = fraction(event);
              if (!start || !point) return;
              setDraft({
                x: Math.min(start.x, point.x),
                y: Math.min(start.y, point.y),
                w: Math.abs(point.x - start.x),
                h: Math.abs(point.y - start.y),
              });
            }
          : undefined
      }
      onPointerUp={
        placing
          ? (event) => {
              const start = drag.current;
              drag.current = null;
              setDraft(null);
              const point = fraction(event);
              if (!start || !point || !signatures) return;
              const x = Math.min(start.x, point.x);
              const y = Math.min(start.y, point.y);
              const w = Math.abs(point.x - start.x);
              const h = Math.abs(point.y - start.y);
              if (w >= 0.04 && h >= 0.03) {
                signatures.onDrawn({ page: number, x, y, w, h });
                return;
              }
              // A click places a rectangle of the stamp's own size, starting where it was made.
              if (!viewport) return;
              const box = stampBox(
                viewport.width / viewport.scale,
                viewport.height / viewport.scale,
              );
              signatures.onDrawn({
                page: number,
                x: Math.min(start.x, 1 - box.w),
                y: Math.min(start.y, 1 - box.h),
                ...box,
              });
            }
          : undefined
      }
    >
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
      <div aria-hidden className="absolute inset-0">
        {marks.flatMap((mark) =>
          mark.rects.map((rect, index) => (
            <span
              key={`${mark.key}-${index}`}
              data-ui={mark.noteIds ? "pdf-note-mark" : "pdf-link"}
              style={{
                left: `calc(${rect.x * 100}% - 1px)`,
                top: `calc(${rect.y * 100}% - 1px)`,
                width: `calc(${rect.width * 100}% + 2px)`,
                height: `calc(${rect.height * 100}% + 2px)`,
              }}
              className={`absolute rounded-sm transition-colors ${
                mark.noteIds
                  ? flash === mark.key
                    ? "bg-yellow-400/70"
                    : hover?.key === mark.key
                      ? "bg-yellow-300/60"
                      : "bg-yellow-300/40"
                  : flash === mark.key
                    ? "bg-accent/60"
                    : hover?.key === mark.key
                      ? "bg-accent/45"
                      : "bg-accent/30"
              }`}
            />
          )),
        )}
        {found.flatMap((hit, index) =>
          hit.rects.map((rect, rectIndex) => (
            <span
              key={`find-${index}-${rectIndex}`}
              data-ui={hit.current ? "pdf-find-current" : "pdf-find-hit"}
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `max(${rect.width * 100}%, 2px)`,
                height: `${rect.height * 100}%`,
              }}
              className={`pointer-events-none absolute ${hit.current ? "bg-accent/50" : "bg-accent/25"}`}
            />
          )),
        )}
      </div>
      <div ref={textRef} data-text-layer data-page={number} className="textLayer" />
      {areas.map(({ area, at }) => {
        const place = {
          left: `${at.x * 100}%`,
          top: `${at.y * 100}%`,
          width: `${at.width * 100}%`,
          height: `${at.height * 100}%`,
        };
        const className = `absolute z-[5] rounded-sm hover:bg-accent/15 ${placing ? "pointer-events-none" : ""}`;
        if (area.url)
          return (
            <a
              key={area.id}
              data-ui="pdf-uri"
              href={area.url}
              target="_blank"
              rel="noopener noreferrer"
              title={area.url}
              style={place}
              className={className}
              onClick={(event) => event.stopPropagation()}
            />
          );
        const page = area.action ? namedActionPage(area.action, number, doc.numPages) : null;
        if (!area.dest && page === null) return null;
        return (
          <a
            key={area.id}
            data-ui="pdf-goto"
            href={`#page=${page ?? ""}`}
            aria-label={t("Ir al apartado")}
            style={place}
            className={className}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onGoTo(page !== null ? { page } : { dest: area.dest });
            }}
          />
        );
      })}
      {badges.map(({ note, left, top }) => (
        <button
          key={note.id}
          type="button"
          data-ui="pdf-embedded-note"
          aria-label={t("Nota de {name}", { name: note.author || t("Sin autor") })}
          onClick={(event) => {
            event.stopPropagation();
            onBubble({ pdfNote: note }, event.clientX, event.clientY);
          }}
          style={{
            left: `clamp(0px, calc(${left * 100}% - 10px), calc(100% - 20px))`,
            top: `clamp(0px, calc(${top * 100}% - 10px), calc(100% - 20px))`,
          }}
          className="absolute z-10 grid size-5 place-items-center rounded-full bg-yellow-300 text-yellow-950 shadow ring-1 ring-yellow-600/40"
        >
          <MessageSquare className="size-3" />
        </button>
      ))}
      {draft ? (
        <span
          className="pointer-events-none absolute bg-accent/10"
          style={{
            left: `${draft.x * 100}%`,
            top: `${draft.y * 100}%`,
            width: `${draft.w * 100}%`,
            height: `${draft.h * 100}%`,
          }}
        />
      ) : null}
      {pageBoxes.map((box) => (
        <div
          key={box.id}
          data-ui="pdf-sign"
          data-status={box.status}
          // A signed box shows the stamped signature as it is: no tint over it.
          className={`absolute ${box.status === "signed" ? (!box.stale && !signatures?.isOwner ? "pointer-events-none" : "") : "bg-accent/5"}`}
          style={{
            left: `${box.x * 100}%`,
            top: `${box.y * 100}%`,
            width: `${box.w * 100}%`,
            height: `${box.h * 100}%`,
          }}
        >
          <span
            className={`absolute bottom-full left-0 mb-0.5 max-w-full truncate rounded px-1 text-[10px] leading-4 ${box.stale ? "bg-danger/15 text-danger" : "bg-surface/95 text-fg"}`}
          >
            {box.stale
              ? t("Firmada · el documento cambió después")
              : box.status === "signed"
                ? box.signerName
                : `${box.signerName} · ${box.status === "declined" ? t("Rechazada") : t("Pendiente")}`}
          </span>
          <SignBoxButtons box={box} signatures={signatures} />
        </div>
      ))}
    </div>
  );
}

/** Buttons on one signature rectangle; which ones show comes from boxActions. */
function SignBoxButtons({
  box,
  signatures,
}: {
  box: PdfSignBox;
  signatures: PdfSignLayer | undefined;
}) {
  if (!signatures) return null;
  const can = boxActions(box, { canPlace: signatures.canPlace, isOwner: signatures.isOwner });
  if (!can.sign && !can.decline && !can.remove && !can.reject) return null;
  const button = (label: string, onClick: () => void, primary = false) => (
    <button
      type="button"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        // The page handler would also follow a link or open a note under the button.
        event.stopPropagation();
        onClick();
      }}
      className={`pointer-events-auto h-6 rounded px-1.5 text-[10px] ${primary ? "bg-accent font-medium text-accent-fg" : "bg-surface text-muted"}`}
    >
      {label}
    </button>
  );
  // Under a signed box, so the buttons never cover the signature; inside a pending one.
  const where = box.status === "signed" ? "top-full" : "bottom-0";
  return (
    <span className={`absolute inset-x-0 ${where} flex justify-end gap-1 p-0.5`}>
      {can.sign ? button(t("Firmar"), () => signatures.onSign(box.id), true) : null}
      {can.decline ? button(t("Rechazar"), () => signatures.onDecline(box.id)) : null}
      {can.reject ? button(t("Rechazar firma"), () => signatures.onReject(box.id)) : null}
      {can.remove ? button(t("Quitar"), () => signatures.onRemove(box.id)) : null}
    </span>
  );
}
