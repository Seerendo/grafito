import { useEffect, useRef } from "react";
import { create } from "zustand";
import { t } from "@/app/i18n";
import { useWindowInfo } from "@/app/window-context";

/**
 * Printing. Whatever is printed is laid out in a hidden frame of its own, so the paper has the
 * document and nothing of Grafito around it, and the browser's print dialog does the rest. The
 * frame runs no scripts: what it holds may come from someone else's note or email.
 */

type Printer = () => void | Promise<void>;

/** What each open document prints with, while its viewer can. */
const usePrinters = create<{ byDoc: Record<string, Printer> }>(() => ({ byDoc: {} }));

/** What printing is doing, or why it could not; `stop` gives up a long one. */
export const usePrintNotice = create<{ text: string; failed: boolean; stop: (() => void) | null }>(
  () => ({ text: "", failed: false, stop: null }),
);

/** The viewer of a document says how it prints; null while it cannot. */
export function usePrinter(docId: string, print: Printer | null): void {
  const latest = useRef(print);
  useEffect(() => {
    latest.current = print;
  });
  const able = Boolean(print);
  useEffect(() => {
    if (!able) return;
    const printer: Printer = () => latest.current?.();
    usePrinters.setState((state) => ({ byDoc: { ...state.byDoc, [docId]: printer } }));
    return () =>
      usePrinters.setState((state) => {
        if (state.byDoc[docId] !== printer) return state;
        const { [docId]: _gone, ...byDoc } = state.byDoc;
        return { byDoc };
      });
  }, [docId, able]);
}

/** Prints the document that is open, or null when its viewer cannot. */
export function usePrint(docId: string | null): (() => void) | null {
  const printer = usePrinters((state) => (docId ? state.byDoc[docId] : undefined));
  return printer ? () => void run(printer) : null;
}

/** Ctrl+P (⌘P) in the window in front prints its document instead of the screen of Grafito. */
export function usePrintKey(print: (() => void) | null): void {
  const { focused } = useWindowInfo();
  const latest = useRef(print);
  useEffect(() => {
    latest.current = print;
  });
  const able = Boolean(print) && focused;
  useEffect(() => {
    if (!able) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "p" || event.defaultPrevented) return;
      event.preventDefault();
      latest.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [able]);
}

let busy = false;

/** One at a time, with its notice and its failure told. */
export async function run(print: Printer): Promise<void> {
  if (busy) return;
  busy = true;
  usePrintNotice.setState({ text: "", failed: false, stop: null });
  try {
    await print();
    usePrintNotice.setState({ text: "", stop: null });
  } catch (failure) {
    if (failure instanceof Stopped) usePrintNotice.setState({ text: "", stop: null });
    else {
      console.warn("[print] could not print", failure);
      usePrintNotice.setState({ text: t("No se pudo imprimir."), failed: true, stop: null });
    }
  } finally {
    busy = false;
  }
}

class Stopped extends Error {}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

/** The frame of the last print: some browsers still read it while their dialog is open. */
let last: { frame: HTMLIFrameElement; free: () => void } | null = null;

async function printHtml(
  body: string,
  { title, css = "", head = "", free = () => {} }: PrintPage,
): Promise<void> {
  last?.frame.remove();
  last?.free();
  const frame = document.createElement("iframe");
  last = { frame, free };
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.dataset.ui = "print-frame";
  // As wide as a sheet, so what measures itself does it for paper.
  frame.style.cssText =
    "position:fixed;left:-10000px;top:0;width:720px;height:1000px;border:0;visibility:hidden";
  const loaded = new Promise<void>((resolve) =>
    frame.addEventListener("load", () => resolve(), { once: true }),
  );
  frame.srcdoc = `<!doctype html><html lang="${document.documentElement.lang}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>${head}<style>
html,body{margin:0;padding:0;background:#fff;height:auto;overflow:visible}
*{print-color-adjust:exact;-webkit-print-color-adjust:exact}
${css}</style></head><body>${body}</body></html>`;
  document.body.append(frame);
  await loaded;
  const page = frame.contentWindow;
  if (!page) throw new Error("no frame");
  await page.document.fonts?.ready;
  // The name of the document is the one «Save as PDF» proposes: some browsers take the page's.
  const before = document.title;
  document.title = title;
  try {
    page.focus();
    page.print();
  } finally {
    document.title = before;
  }
}

type PrintPage = { title: string; css?: string; head?: string; free?: () => void };

const SHEET_CSS = "@page{margin:14mm}";

/** A picture, whole on one sheet. */
export function printPicture(url: string, title: string, free?: () => void): Promise<void> {
  return printHtml(`<img src="${escapeHtml(url)}" alt="">`, {
    title,
    free,
    css: `${SHEET_CSS} body{text-align:center} img{max-width:100%;max-height:96vh}`,
  });
}

/** Drawings, each on its own landscape sheet. */
export function printSheets(sheets: readonly string[], title: string): Promise<void> {
  return printHtml(sheets.map((sheet) => `<div class="sheet">${sheet}</div>`).join(""), {
    title,
    css: `@page{size:A4 landscape;margin:10mm} body{color-scheme:light}
.sheet{break-after:page;break-inside:avoid} .sheet:last-child{break-after:auto}
svg{display:block;max-width:100%;height:auto}`,
  });
}

/** Plain text as it is written. */
export function printText(text: string, title: string): Promise<void> {
  return printHtml(`<pre>${escapeHtml(text)}</pre>`, {
    title,
    css: `${SHEET_CSS} pre{margin:0;font:10pt/1.45 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}`,
  });
}

/** The body of a message in its own frame, unfolded in the page and kept apart from its styles. */
function unframe(frame: HTMLIFrameElement): string {
  const inside = frame.contentDocument;
  if (!inside) return "";
  const styles = [...inside.querySelectorAll("style")].map((style) => style.outerHTML).join("");
  return `<div><template shadowrootmode="open">${styles}<div style="padding:16px">${inside.body.innerHTML}</div></template></div>`;
}

/**
 * Something on the screen as a document: its text stays text, on white paper whatever the theme.
 * `.pdf-sheet` gives the colors of paper; see styles.css.
 */
export function printElement(element: HTMLElement, title: string): Promise<void> {
  const copy = element.cloneNode(true) as HTMLElement;
  // What a copy does not carry: what was drawn, what was typed and what is in a frame.
  const pairs = <T extends HTMLElement>(selector: string) => {
    const copies = copy.querySelectorAll<T>(selector);
    return [...element.querySelectorAll<T>(selector)].map(
      (from, at) => [from, copies[at]!] as const,
    );
  };
  const frames: string[] = [];
  for (const [from, to] of pairs<HTMLIFrameElement>("iframe")) {
    const place = document.createElement("div");
    place.dataset.printFrame = String(frames.push(unframe(from)) - 1);
    to.replaceWith(place);
  }
  for (const [from, to] of pairs<HTMLCanvasElement>("canvas")) {
    const image = document.createElement("img");
    try {
      image.src = from.toDataURL("image/png");
    } catch {
      continue;
    }
    image.style.cssText = `width:${from.clientWidth}px;max-width:100%`;
    to.replaceWith(image);
  }
  for (const [from, to] of pairs<HTMLInputElement>("input"))
    to.toggleAttribute("checked", from.checked);
  for (const image of copy.querySelectorAll("img")) image.removeAttribute("loading");
  for (const extra of copy.querySelectorAll("button, [data-no-print]"))
    if (!extra.textContent?.trim() || extra.hasAttribute("data-no-print")) extra.remove();
  for (const folded of copy.querySelectorAll("details:not([open])")) folded.remove();
  const html = copy.outerHTML.replace(
    /<div data-print-frame="(\d+)"><\/div>/g,
    (_, at) => frames[Number(at)] ?? "",
  );
  const head = [...document.querySelectorAll('link[rel="stylesheet"], style')]
    .map((style) => style.outerHTML)
    .join("");
  return printHtml(
    // The sheet of a note is one already.
    element.classList.contains("pdf-sheet") ? html : `<div class="pdf-sheet">${html}</div>`,
    {
      title,
      head,
      css: `${SHEET_CSS}
html,body{background:#fff!important;color-scheme:light}
.pdf-sheet{width:auto;padding:0}
.pdf-sheet>*{padding-left:0!important;padding-right:0!important;height:auto!important;max-height:none!important;max-width:none!important;overflow:visible!important}
img,svg,tr,[data-card]{break-inside:avoid}
h1,h2,h3,h4{break-after:avoid}
img,svg{max-width:100%}
pre{white-space:pre-wrap;overflow-wrap:anywhere}`,
    },
  );
}

/** Dots per inch the pages of a PDF are drawn at, less in one with very large pages. */
const PRINT_DPI = 200;
const MAX_PIXELS = 12_000_000;

type PdfDocument = import("pdfjs-dist").PDFDocumentProxy;

/**
 * A PDF, page by page as pictures: the same way in every browser, phones included, where a PDF
 * inside a page cannot be printed. Each sheet has the size of its page.
 */
export async function printPdfDocument(doc: PdfDocument, title: string): Promise<void> {
  let stopped = false;
  const stop = () => {
    stopped = true;
  };
  const urls: string[] = [];
  const free = () => urls.forEach((url) => URL.revokeObjectURL(url));
  const sizes = new Map<string, string>();
  const sheets: string[] = [];
  try {
    for (let number = 1; number <= doc.numPages; number += 1) {
      usePrintNotice.setState({
        text: t("Preparando la impresión… {0} de {1}", { 0: number, 1: doc.numPages }),
        stop,
      });
      const page = await doc.getPage(number);
      const points = page.getViewport({ scale: 1 });
      const scale = Math.min(
        PRINT_DPI / 72,
        Math.sqrt(MAX_PIXELS / Math.max(1, points.width * points.height)),
      );
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvas, viewport, intent: "print" }).promise;
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      canvas.width = 0;
      if (stopped) throw new Stopped();
      if (!blob) throw new Error("page not drawn");
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const size = `${points.width.toFixed(2)}pt ${points.height.toFixed(2)}pt`;
      const name = sizes.get(size) ?? `sheet${sizes.size}`;
      sizes.set(size, name);
      sheets.push(`<div class="${name}"><img src="${url}" alt=""></div>`);
    }
    usePrintNotice.setState({ text: t("Preparando la impresión…"), stop: null });
    const rules = [...sizes].map(([size, name]) => {
      const [width, height] = size.split(" ");
      return `@page ${name}{size:${size};margin:0} .${name}{page:${name};width:${width};height:${height}}`;
    });
    await printHtml(sheets.join(""), {
      title,
      free,
      css: `@page{margin:0} ${rules.join(" ")}
div{overflow:hidden;break-after:page} div:last-child{break-after:auto} img{display:block;width:100%;height:100%}`,
    });
  } catch (failure) {
    if (last?.free !== free) free();
    throw failure;
  }
}

/** A PDF that is not open in the viewer: one just made, for instance. */
export async function printPdfBytes(data: ArrayBuffer | Uint8Array, title: string): Promise<void> {
  const { loadPdfJs } = await import("@/components/vault/pdf-lib");
  const lib = await loadPdfJs();
  const task = lib.getDocument({ data: new Uint8Array(data).slice(), useSystemFonts: true });
  try {
    await printPdfDocument(await task.promise, title);
  } finally {
    void task.destroy();
  }
}
