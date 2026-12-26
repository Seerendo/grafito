import { actorName } from "@/app/actor";
import { uploadVaultFile } from "@/app/files";
import { can } from "@/app/permissions";
import { enqueueUpload, measureSyncWith, type UploadDestination } from "@/app/upload-queue";
import { useVault } from "@/app/vault/store";
import { knownFolderToServer, markKnown, syncTotals, syncVault } from "@/app/vault/sync";
import { PERMISSION } from "@/domain/permissions";
import type { Document, Portfolio } from "@/domain/vault/types";
import { uuid } from "@/lib/uuid";
import { importFolder, importNote, reportImport } from "@/server/vault.functions";
import { getLocale, t } from "@/app/i18n";
import { DRAWING_MIME, emptyDrawing } from "@/domain/vault/drawing";
import { LATEX_EXTENSION, LATEX_MIME, latexTemplate } from "@/domain/vault/latex";
import { ignoredUpload } from "@/domain/vault/folders";
import { uploadTitleBase } from "@/domain/vault/upload-names";
import { asIncoming, type Dropped, type IncomingFile } from "@/domain/vault/dropped-entries";
import { APP_EXTENSION, APP_MIME, emptyAppFile } from "@/domain/vault/app";
import { emptyTableFile, TABLE_EXTENSION, TABLE_MIME } from "@/domain/vault/table";
import { blankOfficeFile, OFFICE_KINDS, type OfficeKind } from "@/domain/vault/office-blank";

measureSyncWith(() => ({ syncMs: syncTotals.ms, syncs: syncTotals.runs }));

const DOC_MIME = "application/x-grafito-document";
const PORT_MIME = "application/x-grafito-portfolio";

export function isExternalFileDrag(data: DataTransfer | null): boolean {
  if (!data) return false;
  const types = [...data.types];
  if (!types.includes("Files")) return false;
  if (types.includes(DOC_MIME) || types.includes(PORT_MIME)) return false;
  return true;
}

function isMarkdownFile(file: File) {
  return /\.(md|markdown)$/i.test(file.name) || file.type === "text/markdown";
}

export {
  asIncoming,
  droppedNothing,
  readDroppedEntries,
  type Dropped,
  type IncomingFile,
} from "@/domain/vault/dropped-entries";

/** Show what the server stored and record it as synchronized, so no push sends it again. */
function showImported(
  owner: string | null,
  items: { docs?: Document[]; portfolios?: Portfolio[] },
): void {
  useVault.getState().addImported(items);
  if (!owner) return;
  const state = useVault.getState();
  const docIds = new Set((items.docs ?? []).map((doc) => doc.id));
  const folderIds = new Set((items.portfolios ?? []).map((portfolio) => portfolio.id));
  markKnown(owner, {
    docs: state.documents.filter((doc) => docIds.has(doc.id)),
    portfolios: state.portfolios.filter((portfolio) => folderIds.has(portfolio.id)),
  });
}

/**
 * The personal vault as an upload destination. Folders, notes and files are stored on the
 * server one by one, each under an id the browser chose, and shown here once the server has
 * them; nothing is selected or unfolded. A retried request never makes a second copy.
 */
export function personalDestination(portfolioId: string | null): UploadDestination {
  const owner = useVault.getState().owner;
  const label =
    useVault.getState().portfolios.find((portfolio) => portfolio.id === portfolioId)?.name ??
    t("Carpeta Personal");
  const show = (items: { docs?: Document[]; portfolios?: Portfolio[] }) =>
    showImported(owner, items);
  return {
    label,
    rootId: portfolioId,
    prepare: async () => {
      if (!owner) return "La sesión cambió; la carga se detuvo.";
      // A destination made a moment ago may still be on its way to the server.
      await syncVault(owner);
      if (portfolioId && !knownFolderToServer(owner, portfolioId))
        return "La carpeta de destino todavía no está en el servidor. Vuelve a intentarlo.";
      return null;
    },
    findFolder: (parentId, name) =>
      useVault
        .getState()
        .portfolios.find((portfolio) => portfolio.parentId === parentId && portfolio.name === name)
        ?.id ?? null,
    createFolder: async (parentId, name, importId) => {
      if (!can(PERMISSION.portfoliosManage)) throw new Error("No puedes crear portafolios aquí.");
      const result = await importFolder({ data: { id: uuid(), name, parentId, importId } });
      if (!result.ok) throw new Error(result.error);
      show({ portfolios: [result.portfolio] });
      return result.portfolio.id;
    },
    hasDoc: (docId) => useVault.getState().documents.some((doc) => doc.id === docId),
    hasFile: (folderId, name, size) =>
      useVault
        .getState()
        .documents.some(
          (doc) =>
            doc.portfolioId === folderId &&
            doc.kind === "file" &&
            doc.file?.name === name &&
            doc.file.size === size,
        ),
    putFile: async (file, folderId, signal, importId, docId, name, held) => {
      const vault = useVault.getState();
      const actor = actorName();
      if (isMarkdownFile(file)) {
        if (!can(PERMISSION.notesCreate)) throw new Error("Tu rol no permite crear notas.");
        const text = await file.text();
        const base =
          uploadTitleBase(file.name.replace(/\.(md|markdown)$/i, "").trim()) || t("Sin título");
        const now = Date.now();
        const result = await importNote({
          data: {
            importId,
            doc: {
              id: docId,
              title: vault.freeTitle(folderId, base, "markdown"),
              kind: "markdown",
              portfolioId: folderId,
              content: text,
              links: [],
              pinned: false,
              createdAt: now,
              updatedAt: now,
              createdBy: actor,
              updatedBy: actor,
            },
          },
        });
        if (!result.ok) throw new Error(result.error);
        show({ docs: [result.doc] });
        return;
      }
      if (!can(PERMISSION.filesUpload)) throw new Error("Tu rol no permite subir archivos.");
      const base = uploadTitleBase(file.name.replace(/\.[^.]+$/, "") || file.name);
      const stored = await uploadVaultFile(
        file,
        { portfolioId: folderId },
        {
          signal,
          importId,
          name,
          held,
          doc: {
            id: docId,
            title: vault.freeTitle(folderId, base, "file"),
            name,
            mime: file.type || "application/octet-stream",
            createdAt: Date.now(),
            actor,
          },
        },
      );
      if (!stored.doc) throw new Error("El servidor no guardó el documento del archivo.");
      show({ docs: [stored.doc] });
    },
    checkpoint: async () => {
      const current = useVault.getState().owner;
      if (current && current === owner) await syncVault(current);
    },
    stillValid: () => useVault.getState().owner === owner,
    report: async (summary) => {
      await reportImport({ data: summary });
    },
  };
}

/**
 * Upload files and folders into the personal vault in the background (see upload-queue.ts).
 * Markdown becomes notes; other files upload in chunks. open uploads a single file at once and
 * opens it, for new drawings and tables.
 */
export async function ingestExternalFiles(
  files: FileList | Array<File | IncomingFile> | Dropped,
  portfolioId: string | null,
  options?: { open?: boolean },
) {
  const dropped: Dropped =
    "folders" in files && !(files instanceof FileList)
      ? files
      : { files: [...files].map((item) => asIncoming(item)), folders: [] };
  const list = dropped.files.filter(
    (item) => !ignoredUpload(item.relativePath) && !ignoredUpload(item.file.name),
  );
  const unreadable = dropped.unreadable ?? [];
  if (list.length === 0 && dropped.folders.length === 0 && unreadable.length === 0 && !dropped.more)
    return;
  if (options?.open && list[0]) {
    await uploadAndOpen(list[0].file, portfolioId);
    return;
  }
  await enqueueUpload(
    { files: list, folders: dropped.folders, unreadable, more: dropped.more },
    personalDestination(portfolioId),
  );
}

/** A single new file (a drawing, a table, a LaTeX document), stored on the server and opened. */
async function uploadAndOpen(file: File, portfolioId: string | null): Promise<void> {
  const owner = useVault.getState().owner;
  let error: string | null = null;
  try {
    if (!can(PERMISSION.filesUpload)) throw new Error(t("Tu rol no permite subir archivos."));
    // A folder made a moment ago may still be on its way to the server.
    if (owner && portfolioId && !knownFolderToServer(owner, portfolioId)) await syncVault(owner);
    const base = file.name.replace(/\.[^.]+$/, "") || file.name;
    const stored = await uploadVaultFile(
      file,
      { portfolioId },
      {
        doc: {
          id: uuid(),
          title: useVault.getState().freeTitle(portfolioId, base, "file"),
          name: file.name,
          mime: file.type || "application/octet-stream",
          createdAt: Date.now(),
          actor: actorName(),
        },
      },
    );
    if (!stored.doc) throw new Error(t("El servidor no guardó el documento del archivo."));
    showImported(owner, { docs: [stored.doc] });
    useVault.getState().setActive(stored.doc.id);
  } catch (failure) {
    error =
      failure instanceof Error ? failure.message : t("No se pudo subir «{0}».", { 0: file.name });
  }
  if (error) useVault.getState().setDialog({ type: "upload-error", message: error });
}

/** Create and open an empty Excalidraw drawing in portfolioId. */
export async function createDrawing(portfolioId: string | null): Promise<void> {
  const file = new File([emptyDrawing()], `${t("Dibujo")}.excalidraw`, { type: DRAWING_MIME });
  await ingestExternalFiles([file], portfolioId, { open: true });
}

/** Create and open a LaTeX document from the template; see domain/vault/latex.ts. */
export async function createLatex(portfolioId: string | null): Promise<void> {
  const name = t("Documento LaTeX");
  const file = new File([latexTemplate(name)], `${name}${LATEX_EXTENSION}`, { type: LATEX_MIME });
  await ingestExternalFiles([file], portfolioId, { open: true });
}

/** The blank Office files offered by the folder's button (`label`) and the row menu (`menu`). */
export const NEW_OFFICE_ITEMS: { kind: OfficeKind; label: string; menu: string }[] = [
  { kind: "document", label: "Documento (.docx)", menu: "Nuevo documento (.docx)" },
  { kind: "spreadsheet", label: "Hoja de cálculo (.xlsx)", menu: "Nueva hoja de cálculo (.xlsx)" },
  { kind: "presentation", label: "Presentación (.pptx)", menu: "Nueva presentación (.pptx)" },
];

/** Create and open a blank .docx, .xlsx or .pptx; the Office editor opens it. */
export async function createOffice(kind: OfficeKind, portfolioId: string | null): Promise<void> {
  const lang = getLocale() === "en" ? "en" : "es";
  const { extension, mime, title } = OFFICE_KINDS[kind];
  const bytes = blankOfficeFile(kind, lang);
  const file = new File([bytes.buffer as ArrayBuffer], `${title[lang]}${extension}`, {
    type: mime,
  });
  await ingestExternalFiles([file], portfolioId, { open: true });
}

/** Create and open an empty data table in portfolioId; see domain/vault/table.ts. */
export async function createTable(portfolioId: string | null): Promise<void> {
  const file = new File([emptyTableFile()], `${t("Tabla")}${TABLE_EXTENSION}`, {
    type: TABLE_MIME,
  });
  await ingestExternalFiles([file], portfolioId, { open: true });
}

/** Create and open an application without pages in portfolioId; see domain/vault/app.ts. */
export async function createApp(portfolioId: string | null): Promise<void> {
  const file = new File([emptyAppFile()], `${t("Aplicación")}${APP_EXTENSION}`, {
    type: APP_MIME,
  });
  await ingestExternalFiles([file], portfolioId, { open: true });
}
