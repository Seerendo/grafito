import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { FolderPen, FolderPlus, Trash2 } from "lucide-react";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { folderNameError } from "@/domain/mail/message";
import { mailFolderCreate, mailFolderDelete, mailFolderRename } from "@/server/mailbox.functions";

/**
 * Folders managed from the mail screen: a new one (in an account, at the top or inside another),
 * a new name, or deleting an empty one. Each change goes to the mail server first; the list
 * shows what the server answered.
 */

export type FolderItem = {
  id: string;
  accountId: string;
  name: string;
  path: string;
  total: number;
};

export type FolderEdit =
  | { mode: "create"; accountId: string; parentId: string | null }
  | { mode: "rename"; folder: FolderItem }
  | { mode: "delete"; folder: FolderItem };

export function FolderDialog({
  edit,
  folders,
  onClose,
  onDone,
}: {
  edit: FolderEdit;
  /** The account's own folders, for «Dentro de». */
  folders: FolderItem[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState(edit.mode === "rename" ? edit.folder.name : "");
  const [parentId, setParentId] = useState(edit.mode === "create" ? (edit.parentId ?? "") : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    if (busy) return;
    if (edit.mode !== "delete") {
      const problem = folderNameError(name);
      if (problem) {
        setError(problem);
        return;
      }
    }
    setBusy(true);
    setError("");
    const answer =
      edit.mode === "create"
        ? await mailFolderCreate({
            data: { accountId: edit.accountId, name: name.trim(), parentId: parentId || null },
          }).catch(() => null)
        : edit.mode === "rename"
          ? await mailFolderRename({ data: { id: edit.folder.id, name: name.trim() } }).catch(
              () => null,
            )
          : await mailFolderDelete({ data: { id: edit.folder.id } }).catch(() => null);
    setBusy(false);
    if (!answer || !answer.ok) {
      setError(answer && "error" in answer ? answer.error : "No se pudo completar.");
      return;
    }
    toast(
      edit.mode === "create"
        ? t("Carpeta «{0}» creada.", { 0: name.trim() })
        : edit.mode === "rename"
          ? t("Carpeta renombrada a «{0}».", { 0: name.trim() })
          : t("Carpeta «{0}» borrada.", { 0: edit.folder.path }),
    );
    onDone();
  };

  const title =
    edit.mode === "create"
      ? t("Nueva carpeta")
      : edit.mode === "rename"
        ? t("Cambiar el nombre de la carpeta")
        : t("Borrar la carpeta");

  return (
    <Modal title={title} onClose={busy ? () => undefined : onClose}>
      <form
        data-ui="mail-folder-dialog"
        className="flex flex-col gap-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {edit.mode === "delete" ? (
          <p>
            {t("¿Borrar la carpeta «{0}» del servidor de correo?", { 0: edit.folder.path })}{" "}
            {t("Solo se puede borrar si está vacía.")}
          </p>
        ) : (
          <>
            <label className="flex flex-col gap-1">
              <span className="text-muted">{t("Nombre")}</span>
              <input
                autoFocus
                data-ui="mail-folder-name"
                value={name}
                maxLength={200}
                onChange={(event) => setName(event.target.value)}
                className="h-10 rounded-md border border-line bg-inset px-3"
              />
            </label>
            {edit.mode === "create" && folders.length ? (
              <label className="flex flex-col gap-1">
                <span className="text-muted">{t("Dentro de")}</span>
                <select
                  data-ui="mail-folder-parent"
                  value={parentId}
                  onChange={(event) => setParentId(event.target.value)}
                  className="h-10 rounded-md border border-line bg-inset px-2"
                >
                  <option value="">{t("Ninguna (arriba del todo)")}</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.path}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </>
        )}
        {error ? (
          <p role="alert" className="text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="h-10 rounded-md border border-line px-4 hover:bg-elevated"
          >
            {t("Cancelar")}
          </button>
          <button
            type="submit"
            disabled={busy}
            className={`h-10 rounded-md px-4 font-medium ${edit.mode === "delete" ? "bg-danger text-white" : "bg-accent text-accent-fg"} disabled:opacity-60`}
          >
            {edit.mode === "create"
              ? t("Crear")
              : edit.mode === "rename"
                ? t("Guardar")
                : t("Borrar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Right click on one of the account's own folders. */
export function FolderMenu({
  x,
  y,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  onPick: (action: "create" | "rename" | "delete") => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const close = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  const width = 220;
  const item = (action: "create" | "rename" | "delete", label: string, icon: React.ReactNode) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => onPick(action)}
      className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-elevated"
    >
      {icon}
      {t(label)}
    </button>
  );
  return createPortal(
    <>
      <div
        className="fixed inset-0 z-40"
        onMouseDown={onClose}
        onContextMenu={(event) => {
          event.preventDefault();
          onClose();
        }}
      />
      <div
        role="menu"
        data-ui="mail-folder-menu"
        style={{
          left: Math.min(x, window.innerWidth - width - 8),
          top: Math.min(y, window.innerHeight - 130),
          width,
        }}
        className="fixed z-50 rounded-md border border-line bg-surface p-1 shadow-2xl"
      >
        {item("create", "Nueva subcarpeta", <FolderPlus className="size-4 text-faint" />)}
        {item("rename", "Cambiar nombre", <FolderPen className="size-4 text-faint" />)}
        {item("delete", "Borrar carpeta", <Trash2 className="size-4 text-danger" />)}
      </div>
    </>,
    document.body,
  );
}
