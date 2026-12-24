import { Building2, ChevronRight, Folder } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { refreshInbox, useInbox } from "@/app/inbox";
import { useShareTree, useShareTrees } from "@/app/share-trees";
import { toast } from "@/app/toast";
import { itemsOf } from "@/app/vault/clipboard";
import { useVault } from "@/app/vault/store";
import { syncVault } from "@/app/vault/sync";
import { canEditSharedPortfolio, childrenOf, rootParent } from "@/components/share/shared-tree";
import { Modal } from "@/components/ui/Modal";
import { moveToWorkspace } from "@/server/transfer.functions";

/** Move documents and folders (doc:<id>, port:<id>) from the Carpeta Personal to a workspace. */
export function ToWorkspaceDialog({
  keys,
  start,
  onClose,
}: {
  keys: string[];
  /** Where it was dropped. */
  start?: { shareId: string; folderId: string };
  onClose: () => void;
}) {
  const inbox = useInbox();
  const spaces = inbox?.filter((share) => share.workspace && share.kind === "portfolio");
  const [picked, setPicked] = useState(start?.shareId ?? "");
  const shareId = picked || (spaces?.length === 1 ? spaces[0]!.id : "");
  const tree = useShareTree(shareId || null);
  const [folderId, setFolderId] = useState<string | null>(start?.folderId ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => void refreshInbox(), []);
  // What it was when it was last seen may have changed: folders, and what one may do in them.
  useEffect(() => {
    if (shareId) void useShareTrees.getState().load(shareId, true);
  }, [shareId]);
  const items = itemsOf(keys);
  const name = useVault((state) => {
    if (keys.length !== 1) return "";
    return items.documents.length
      ? (state.documents.find((item) => item.id === items.documents[0])?.title ?? "")
      : (state.portfolios.find((item) => item.id === items.portfolios[0])?.name ?? "");
  });

  const open = tree && tree !== "missing" ? tree : null;
  const root = open ? (childrenOf(open, rootParent(open))[0]?.id ?? null) : null;
  const here =
    folderId && open?.portfolios.some((folder) => folder.id === folderId) ? folderId : root;
  const path: { id: string; name: string }[] = [];
  for (let id: string | null = here; id && open;) {
    const folder = open.portfolios.find((item) => item.id === id);
    if (!folder || path.some((step) => step.id === folder.id)) break;
    path.unshift(folder);
    id = folder.parentId;
  }
  const inside = open && here ? childrenOf(open, here) : [];
  const writable = Boolean(open && here && canEditSharedPortfolio(open, here));

  const move = async () => {
    const { owner } = useVault.getState();
    if (!owner || !here || !shareId) return;
    setBusy(true);
    setError("");
    try {
      // The server moves what it has: first, what was just written here.
      await syncVault(owner);
      const result = await moveToWorkspace({ data: { items, shareId, folderId: here } });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onClose();
      toast(t("Movido a «{0}».", { 0: path.at(-1)?.name ?? "" }));
      await Promise.all([syncVault(owner), useShareTrees.getState().load(shareId, true)]);
    } catch {
      setError("No se pudo mover.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={
        name
          ? t("Mover «{0}» a un espacio de trabajo", { 0: name })
          : t("Mover {n} elementos a un espacio de trabajo", { n: keys.length })
      }
      onClose={onClose}
    >
      <div data-ui="to-workspace" className="space-y-3 text-sm">
        <p className="text-muted">
          {t(
            "Pasa a ser de la organización: sale de tu Carpeta Personal, con su historial y sus comentarios, y lo ve quien ve la carpeta que elijas. Lo que tenías compartido y sus enlaces públicos dejan de funcionar.",
          )}
        </p>
        {!spaces ? (
          <p className="text-faint">{t("Cargando…")}</p>
        ) : !spaces.length ? (
          <p className="text-muted">{t("No tienes ningún espacio de trabajo.")}</p>
        ) : (
          <>
            {spaces.length > 1 ? (
              <div
                role="radiogroup"
                aria-label={t("Espacio de trabajo")}
                className="flex flex-wrap gap-2"
              >
                {spaces.map((space) => (
                  <button
                    key={space.id}
                    type="button"
                    role="radio"
                    aria-checked={space.id === shareId}
                    onClick={() => {
                      setPicked(space.id);
                      setFolderId(null);
                      setError("");
                    }}
                    className={`inline-flex h-9 max-w-full items-center gap-1.5 rounded-md border px-3 ${space.id === shareId ? "border-accent text-fg" : "border-line text-muted hover:text-fg"}`}
                  >
                    <Building2 className="size-4 shrink-0" />
                    <span className="truncate">{space.title}</span>
                  </button>
                ))}
              </div>
            ) : null}
            {shareId && !tree ? <p className="text-faint">{t("Cargando…")}</p> : null}
            {tree === "missing" ? (
              <p className="text-danger">{t("No se pudo abrir el espacio de trabajo.")}</p>
            ) : null}
            {open ? (
              <>
                <nav aria-label={t("Destino")} className="flex flex-wrap items-center gap-0.5">
                  {path.map((step, index) => (
                    <span key={step.id} className="flex min-w-0 items-center gap-0.5">
                      {index ? <ChevronRight className="size-3.5 shrink-0 text-faint" /> : null}
                      <button
                        type="button"
                        aria-current={index === path.length - 1 ? "page" : undefined}
                        onClick={() => setFolderId(step.id)}
                        className={`h-8 max-w-48 truncate rounded px-1.5 hover:bg-elevated ${index === path.length - 1 ? "font-medium text-fg" : "text-muted"}`}
                      >
                        {step.name}
                      </button>
                    </span>
                  ))}
                </nav>
                <ul className="max-h-56 min-h-20 overflow-y-auto rounded-md border border-line p-1">
                  {inside.map((folder) => (
                    <li key={folder.id}>
                      <button
                        type="button"
                        onClick={() => setFolderId(folder.id)}
                        className="flex min-h-10 w-full items-center gap-2 rounded px-2 text-left hover:bg-elevated"
                      >
                        <Folder className="size-4 shrink-0 text-faint" />
                        <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                        <ChevronRight className="size-4 shrink-0 text-faint" />
                      </button>
                    </li>
                  ))}
                  {inside.length ? null : (
                    <li className="px-2 py-2.5 text-faint">{t("No hay portafolios dentro.")}</li>
                  )}
                </ul>
                {writable ? null : (
                  <p className="text-muted">
                    {t("Aquí no puedes añadir nada: entra en un portafolio que puedas editar.")}
                  </p>
                )}
              </>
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
            onClick={onClose}
            className="h-11 rounded-md px-3 text-muted hover:bg-elevated hover:text-fg"
          >
            {t("Cancelar")}
          </button>
          <button
            type="button"
            disabled={busy || !writable}
            onClick={() => void move()}
            className="h-11 rounded-md bg-accent px-4 font-medium text-accent-fg disabled:opacity-60"
          >
            {busy ? t("Moviendo…") : t("Mover aquí")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
