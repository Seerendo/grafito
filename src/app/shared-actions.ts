import { uploadVaultFile } from "@/app/files";
import { useSharedView } from "@/app/shared-view";
import { useVault } from "@/app/vault/store";
import { fetchSharedTree } from "@/app/shared-open";
import { useShareTrees } from "@/app/share-trees";
import {
  addSharedFile,
  colorSharedPortfolio,
  createSharedNote,
  createSharedPortfolio,
} from "@/server/space.functions";
import type { FolderColor } from "@/domain/vault/folder-colors";
import { deleteSharedDoc, deleteSharedPortfolio } from "@/server/workspace-trash.functions";
import { moveShared } from "@/server/shared-move.functions";
import { t } from "@/app/i18n";
import { ignoredUpload } from "@/domain/vault/folders";
import { APP_EXTENSION, APP_MIME, emptyAppFile } from "@/domain/vault/app";
import { emptyTableFile, TABLE_EXTENSION, TABLE_MIME } from "@/domain/vault/table";
import type { Dropped, IncomingFile } from "@/components/vault/ingest-files";
import { enqueueUpload, type UploadDestination } from "@/app/upload-queue";

/**
 * Actions within editable shared portfolios and workspaces, used by viewer buttons and
 * directory menus. Reload shared content after each change. Return an error or null.
 */

/** Read the share again for the windows that show it; a new document (`docId`) opens. */
async function refresh(shareId: string, docId: string | null): Promise<void> {
  const tree = await fetchSharedTree(shareId, true).catch(() => null);
  if (!tree) return;
  useShareTrees.getState().put(tree);
  const view = useSharedView.getState();
  const open = docId ?? (view.tree?.share.id === shareId ? view.docId : null);
  if (open && tree.documents.some((doc) => doc.id === open)) view.openShared(tree, open);
}

export async function newSharedNote(
  shareId: string,
  portfolioId: string | null,
): Promise<string | null> {
  const result = await createSharedNote({ data: { shareId, portfolioId, title: "" } }).catch(
    () => null,
  );
  if (!result?.ok) return result?.error ?? t("No se pudo crear la nota.");
  await refresh(shareId, result.id);
  return null;
}

export async function newSharedPortfolio(
  shareId: string,
  parentId: string | null,
  name: string,
): Promise<string | null> {
  const result = await createSharedPortfolio({ data: { shareId, parentId, name } }).catch(
    () => null,
  );
  if (!result?.ok) return result?.error ?? t("No se pudo crear el portafolio.");
  await refresh(shareId, null);
  return null;
}

export async function uploadToShared(
  shareId: string,
  portfolioId: string | null,
  files: FileList | File[],
  open = false,
): Promise<string | null> {
  if (!open) return uploadFolderToShared(shareId, portfolioId, [...files]);
  let last: string | null = null;
  for (const file of [...files]) {
    try {
      const stored = await uploadVaultFile(file, { shareId, portfolioId });
      const result = await addSharedFile({
        data: { shareId, portfolioId, key: stored.key, name: file.name, mime: file.type },
      });
      if (!result.ok) return result.error;
      last = result.id;
    } catch (error) {
      return error instanceof Error ? error.message : t("No se pudo subir.");
    }
  }
  if (last) await refresh(shareId, last);
  return null;
}

/**
 * An editable shared portfolio as an upload destination. Folders are looked up in the tree read
 * when the job starts; a checkpoint reloads the tree without opening anything.
 */
async function sharedDestination(
  shareId: string,
  portfolioId: string | null,
): Promise<UploadDestination> {
  const tree = await fetchSharedTree(shareId, true).catch(() => null);
  const known = tree?.portfolios ?? [];
  const label =
    known.find((portfolio) => portfolio.id === portfolioId)?.name ??
    tree?.share.title ??
    t("Compartido");
  return {
    label,
    rootId: portfolioId,
    findFolder: (parentId, name) =>
      known.find((portfolio) => portfolio.parentId === parentId && portfolio.name === name)?.id ??
      null,
    createFolder: async (parentId, name) => {
      const result = await createSharedPortfolio({ data: { shareId, parentId, name } }).catch(
        () => null,
      );
      if (!result?.ok) throw new Error(result?.error ?? "No se pudo crear el portafolio.");
      return result.id;
    },
    putFile: async (file, folderId, signal, importId, _docId, name, held) => {
      const stored = await uploadVaultFile(
        file,
        { shareId, portfolioId: folderId },
        { signal, importId, name, held },
      );
      const result = await addSharedFile({
        data: {
          shareId,
          portfolioId: folderId,
          key: stored.key,
          name,
          mime: file.type,
        },
      });
      if (!result.ok) throw new Error(result.error);
    },
    checkpoint: () => refresh(shareId, null),
  };
}

/**
 * Upload files and folders into an editable shared portfolio in the background (see
 * upload-queue.ts). Resolves when the job ends; its panel reports what did not upload.
 */
export async function uploadFolderToShared(
  shareId: string,
  portfolioId: string | null,
  incoming: Array<File | IncomingFile> | Dropped,
): Promise<string | null> {
  const dropped: Dropped = Array.isArray(incoming)
    ? {
        files: incoming.map((item) =>
          item instanceof File
            ? { file: item, relativePath: item.webkitRelativePath || item.name }
            : { file: item.file, relativePath: item.relativePath || item.file.name },
        ),
        folders: [],
      }
    : incoming;
  const files = dropped.files.filter(
    (item) => !ignoredUpload(item.relativePath) && !ignoredUpload(item.file.name),
  );
  const unreadable = dropped.unreadable ?? [];
  if (
    files.length === 0 &&
    dropped.folders.length === 0 &&
    unreadable.length === 0 &&
    !dropped.more
  )
    return null;
  await enqueueUpload(
    { files, folders: dropped.folders, unreadable, more: dropped.more },
    await sharedDestination(shareId, portfolioId),
  );
  return null;
}

export async function deleteFromShared(shareId: string, docId: string): Promise<string | null> {
  const result = await deleteSharedDoc({ data: { shareId, docId } }).catch(() => null);
  if (!result?.ok) return result?.error ?? t("No se pudo eliminar.");
  await refresh(shareId, null);
  return null;
}

export async function colorShared(
  shareId: string,
  portfolioId: string,
  color: FolderColor,
): Promise<string | null> {
  const result = await colorSharedPortfolio({ data: { shareId, portfolioId, color } }).catch(
    () => null,
  );
  if (!result?.ok) return t(result?.error ?? "No se pudo guardar.");
  await refresh(shareId, null);
  return null;
}

/** Move documents and folders to another folder of the same share; null: its top one. */
export async function moveInShared(
  shareId: string,
  items: { kind: "document" | "portfolio"; id: string }[],
  targetId: string | null,
): Promise<void> {
  if (items.length === 0) return;
  const result = await moveShared({ data: { shareId, items, targetId } }).catch(() => null);
  if (!result?.ok) return report(result ? t(result.error) : t("No se pudo mover."));
  await refresh(shareId, null);
  if (result.skipped.length > 0)
    useVault.getState().setDialog({
      type: "upload-error",
      title: "No se movieron todos",
      message: t("Ya hay algo con ese nombre en el destino: {0}.", {
        0: result.skipped.join(", "),
      }),
    });
}

/** Move a portfolio subtree to its owner's trash; workspace trash belongs to its administrators. */
export async function deletePortfolioFromShared(
  shareId: string,
  portfolioId: string,
): Promise<string | null> {
  const result = await deleteSharedPortfolio({ data: { shareId, portfolioId } }).catch(() => null);
  if (!result?.ok) return result?.error ?? t("No se pudo eliminar.");
  await refresh(shareId, null);
  return null;
}

/** Create a table inside a shared portfolio or workspace. */
export async function newSharedTable(
  shareId: string,
  portfolioId: string | null,
): Promise<string | null> {
  const file = new File([emptyTableFile()], `${t("Tabla")}${TABLE_EXTENSION}`, {
    type: TABLE_MIME,
  });
  return uploadToShared(shareId, portfolioId, [file], true);
}

/** Create an application inside a shared portfolio or workspace. */
export async function newSharedApp(
  shareId: string,
  portfolioId: string | null,
): Promise<string | null> {
  const file = new File([emptyAppFile()], `${t("Aplicación")}${APP_EXTENSION}`, {
    type: APP_MIME,
  });
  return uploadToShared(shareId, portfolioId, [file], true);
}

/** Open the system file picker from a user click and upload selections; directory selects a folder. */
export function pickAndUpload(
  shareId: string,
  portfolioId: string | null,
  directory = false,
): void {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  if (directory) {
    input.setAttribute("webkitdirectory", "");
    input.setAttribute("directory", "");
  }
  input.onchange = () => {
    const list = input.files;
    if (!list?.length) return;
    const run = directory
      ? uploadFolderToShared(
          shareId,
          portfolioId,
          [...list].map((file) => ({ file, relativePath: file.webkitRelativePath || file.name })),
        )
      : uploadToShared(shareId, portfolioId, list);
    void run.then(report);
  };
  input.click();
}

/** Display a shared-action error in the vault notification. */
export function report(error: string | null): void {
  if (error)
    useVault
      .getState()
      .setDialog({ type: "upload-error", title: "No se pudo hacer", message: error });
}
