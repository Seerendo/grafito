import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { t } from "@/app/i18n";

/** Width of a small page, in pixels. */
const WIDTH = 104;

/** The pages of a PDF beside it, small: the one being read stands out, and a click goes to one. */
export function PdfPages({
  doc,
  ratio,
  current,
  onPick,
}: {
  doc: PDFDocumentProxy;
  /** Height over width of the first page, until each one is drawn. */
  ratio: number;
  current: number;
  onPick: (page: number) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  // The page being read stays in sight, moving this list alone.
  useEffect(() => {
    const box = list.current?.parentElement;
    const item = list.current?.children[current - 1] as HTMLElement | undefined;
    if (!box || !item) return;
    const top = item.offsetTop;
    if (top < box.scrollTop) box.scrollTop = top - 8;
    else if (top + item.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = top + item.offsetHeight - box.clientHeight + 8;
  }, [current]);
  return (
    <ol ref={list} className="flex flex-col items-center gap-2 py-2">
      {Array.from({ length: doc.numPages }, (_, index) => (
        <li key={index + 1}>
          <button
            type="button"
            data-pdf-thumb={index + 1}
            aria-label={t("Página {0}", { 0: index + 1 })}
            aria-current={current === index + 1 ? "page" : undefined}
            onClick={() => onPick(index + 1)}
            className="group flex flex-col items-center gap-1 rounded-md p-1 text-xs text-muted tabular-nums hover:text-fg aria-[current]:font-medium aria-[current]:text-accent"
          >
            <PdfPicture
              doc={doc}
              number={index + 1}
              ratio={ratio}
              className="group-hover:ring-muted group-aria-[current]:ring-2 group-aria-[current]:ring-accent"
            />
            {index + 1}
          </button>
        </li>
      ))}
    </ol>
  );
}

/** One page of a PDF, drawn when it is about to be seen. The old one stays until the new is ready. */
export function PdfPicture({
  doc,
  number,
  ratio,
  width = WIDTH,
  className = "",
}: {
  doc: PDFDocumentProxy;
  number: number;
  ratio: number;
  /** On the screen, in pixels. */
  width?: number;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [shape, setShape] = useState(ratio);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.some((entry) => entry.isIntersecting)),
      { rootMargin: "300px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const drawn = useRef<{ doc: PDFDocumentProxy; width: number } | null>(null);
  useEffect(() => {
    if (!near || (drawn.current?.doc === doc && drawn.current.width === width)) return;
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    // One passed by while scrolling fast is not drawn.
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const page = await doc.getPage(number);
          const points = page.getViewport({ scale: 1 });
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          const viewport = page.getViewport({ scale: (width * dpr) / points.width });
          if (cancelled) return;
          const buffer = document.createElement("canvas");
          buffer.width = Math.floor(viewport.width);
          buffer.height = Math.floor(viewport.height);
          const render = page.render({ canvas: buffer, viewport });
          task = render;
          await render.promise;
          const shown = canvas.current;
          if (cancelled || !shown) return;
          shown.width = buffer.width;
          shown.height = buffer.height;
          shown.getContext("2d")?.drawImage(buffer, 0, 0);
          drawn.current = { doc, width };
          setShape(points.height / points.width);
        } catch {
          // The document was replaced or closed while this page was drawing.
        }
      })();
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      task?.cancel();
    };
  }, [near, doc, number, width]);
  return (
    <canvas
      ref={canvas}
      aria-hidden
      style={{ width, height: Math.round(width * shape) }}
      className={`rounded-sm bg-white shadow ring-1 ring-line ${className}`}
    />
  );
}
