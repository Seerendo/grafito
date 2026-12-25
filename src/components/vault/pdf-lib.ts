import { modernPdfJs } from "@/domain/pdf-support";

export type PdfJs = typeof import("pdfjs-dist");

let loader: Promise<PdfJs> | null = null;

/** Lazy-load PDF.js and its worker when opening a PDF. */
export function loadPdfJs(): Promise<PdfJs> {
  // Browser-only, excluded from server builds; see DrawingView.
  if (import.meta.env.SSR) return Promise.reject(new Error("PDF.js solo en el navegador"));
  // A browser without the built-ins the modern build calls gets the legacy one (pdf-support.ts).
  loader ??= (
    modernPdfJs()
      ? Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")])
      : Promise.all([
          import("pdfjs-dist/legacy/build/pdf.mjs") as Promise<PdfJs>,
          import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
        ])
  ).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  });
  // What failed is asked for again the next time.
  loader.catch(() => (loader = null));
  return loader;
}
