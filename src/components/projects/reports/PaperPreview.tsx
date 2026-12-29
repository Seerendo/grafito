import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { loadPdfJs } from "@/components/vault/pdf-lib";
import { PdfPicture } from "@/components/vault/PdfPages";

/** The widest a sheet is drawn, in pixels: from there on it is not read any better. */
const WIDEST = 860;
/** Room at both sides of a sheet. */
const ROOM = 24;

/** The sheets of a PDF one under another, as they will be printed. */
export function PaperPreview({
  blob,
  stale,
  page,
}: {
  blob: Blob;
  /** Another one is on its way. */
  stale: boolean;
  /** The sheet to go to; an object, to go twice to the same one. */
  page: { number: number } | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [shown, setShown] = useState<{ doc: PDFDocumentProxy; ratio: number } | null>(null);
  const [wrong, setWrong] = useState(false);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () =>
      setWidth(Math.round(Math.max(160, Math.min(WIDEST, element.clientWidth - ROOM))));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const last = useRef<PDFDocumentProxy | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [lib, bytes] = await Promise.all([loadPdfJs(), blob.arrayBuffer()]);
        if (!live) return;
        const doc = await lib.getDocument({ data: new Uint8Array(bytes), useSystemFonts: true })
          .promise;
        const first = (await doc.getPage(1)).getViewport({ scale: 1 });
        if (!live) return void doc.loadingTask.destroy();
        const before = last.current;
        last.current = doc;
        setShown({ doc, ratio: first.height / first.width });
        setWrong(false);
        // Its sheets stop drawing when they see the new one: they are let first.
        if (before) setTimeout(() => void before.loadingTask.destroy(), 2000);
      } catch {
        if (live) setWrong(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [blob]);
  useEffect(() => () => void last.current?.loadingTask.destroy(), []);
  useEffect(() => {
    if (!page) return;
    const sheet = box.current?.querySelector<HTMLElement>(`[data-sheet="${page.number}"]`);
    if (!sheet || !box.current) return;
    // Alone if it scrolls by itself; otherwise, with the page it is in.
    if (box.current.scrollHeight > box.current.clientHeight + 1)
      box.current.scrollTop = sheet.offsetTop - 12;
    else sheet.scrollIntoView({ block: "start" });
  }, [page]);
  return (
    <div
      ref={box}
      data-ui="paper-preview"
      data-stale={stale || undefined}
      role="group"
      tabIndex={0}
      aria-label={t("Vista previa del PDF")}
      className="relative min-h-60 min-w-0 rounded-xl border border-line bg-inset py-3 @4xl:h-full @4xl:overflow-y-auto"
    >
      {wrong ? (
        <p role="alert" className="px-4 text-sm text-danger">
          {t("No se pudo mostrar la vista previa. Puedes descargar el PDF.")}
        </p>
      ) : shown && width ? (
        <ol className={`grid justify-items-center gap-4 ${stale ? "opacity-60" : ""}`}>
          {Array.from({ length: shown.doc.numPages }, (_, at) => (
            <li key={at} data-sheet={at + 1} className="grid justify-items-center gap-1">
              <PdfPicture doc={shown.doc} number={at + 1} ratio={shown.ratio} width={width} />
              <span className="text-xs text-muted tabular-nums">
                {t("Página {0} de {1}", { 0: at + 1, 1: shown.doc.numPages })}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="px-4 text-sm text-muted">{t("Preparando la vista previa…")}</p>
      )}
    </div>
  );
}
