/**
 * A note to save as PDF, or to print. NotePdfHost renders it off screen, on white paper, and
 * downloads the PDF or opens the print dialog.
 */
export type PdfJob = {
  title: string;
  content: string;
  print?: boolean;
  /** Someone else's note: no pictures from outside, nor files of this vault. */
  shared?: boolean;
};

type Handler = (job: PdfJob) => void;

let handler: Handler | null = null;

export function requestNotePdf(job: PdfJob) {
  handler?.(job);
}

export function bindNotePdf(next: Handler) {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}
