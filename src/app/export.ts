import { requestNotePdf } from "@/app/note-pdf";
import { useVault } from "@/app/vault/store";
import type { Document } from "@/domain/vault/types";
import { mayExport } from "@/server/classification.functions";
import { portfolioZipLink, sharedZipLink } from "@/server/export.functions";

/**
 * Download a portfolio subtree as ZIP, or the entire vault with all. Request and open a signed
 * link; the server builds the ZIP. See server/export.ts.
 */
export async function downloadPortfolio(portfolioId: string): Promise<void> {
  const fail = (message: string) =>
    useVault.getState().setDialog({ type: "upload-error", title: "No se pudo descargar", message });
  try {
    const result = await portfolioZipLink({ data: { portfolioId } });
    if (!result.ok) {
      fail(result.error);
      return;
    }
    const link = window.document.createElement("a");
    link.href = result.url;
    link.click();
  } catch {
    fail("No se pudo preparar la descarga.");
  }
}

/** Download what was chosen of a share or a workspace: one document as it is, the rest as ZIP. */
export async function downloadShared(
  shareId: string,
  items: { portfolios: string[]; documents: string[] },
): Promise<void> {
  const fail = (message: string) =>
    useVault.getState().setDialog({ type: "upload-error", title: "No se pudo descargar", message });
  const result = await sharedZipLink({ data: { shareId, items } }).catch(() => null);
  if (!result) return fail("No se pudo preparar la descarga.");
  if (!result.ok) return fail(result.error);
  // A form: hundreds of chosen documents do not fit in an address.
  const form = window.document.createElement("form");
  form.method = "post";
  form.action = result.url;
  for (const [name, value] of [
    ["t", result.ticket],
    ["items", JSON.stringify(items)],
  ] as const) {
    const field = window.document.createElement("input");
    field.type = "hidden";
    field.name = name;
    field.value = value;
    form.append(field);
  }
  window.document.body.append(form);
  form.submit();
  form.remove();
}

/**
 * Save an owned note as .md or PDF, or print it, unless its folder's classification does not let it out. The
 * text is already in this browser, so without connection there is nobody to ask and it is saved.
 */
export async function exportNote(
  document: Document,
  format: "md" | "pdf" | "print",
): Promise<void> {
  const answer = await mayExport({ data: { docId: document.id } }).catch(() => null);
  if (answer && !answer.ok) {
    useVault.getState().setDialog({
      type: "upload-error",
      title: format === "print" ? "No se pudo imprimir" : "No se pudo descargar",
      message: answer.error,
    });
    return;
  }
  if (format !== "md")
    return requestNotePdf({
      title: document.title,
      content: document.content,
      print: format === "print",
    });
  const url = URL.createObjectURL(new Blob([document.content], { type: "text/markdown" }));
  const link = window.document.createElement("a");
  link.href = url;
  link.download = `${document.title}.md`;
  link.click();
  URL.revokeObjectURL(url);
}
