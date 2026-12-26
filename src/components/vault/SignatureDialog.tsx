import { BadgeCheck, Signature } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { fetchSharedTree } from "@/app/shared-open";
import { useSharedView } from "@/app/shared-view";
import { intl, t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { loadSignatures, useSignatures } from "@/app/signatures";
import { pendingText, signedText } from "@/domain/count";
import { boxActions } from "@/domain/signature-rules";
import type { SignatureLoad, SigningCopy } from "@/domain/signature-view";
import { myPendingSignatures } from "@/server/signature.functions";

/**
 * PDF signature rectangles and stamping status. Signature images are not stored; this is not
 * certificate signing.
 */

/** Owner actions on a request, offered in the list too: its page may be gone after a restore. */
export type SignatureListActions = {
  onReject: (id: string) => void;
  onRemove: (id: string) => void;
};

export function SignatureDialog({
  docId,
  shareId,
  onClose,
  actions,
}: {
  docId: string;
  shareId?: string;
  onClose: () => void;
  actions?: SignatureListActions;
}) {
  const load = useSignatures(docId, shareId);
  const rows = load.status === "loading" ? null : load.rows;

  return (
    <Modal title={t("Firmas")} onClose={onClose}>
      <p className="text-sm text-muted">
        {t(
          "La imagen se usa una sola vez para estampar el PDF y no se guarda. No es un certificado.",
        )}
      </p>
      <ul className="mt-3 max-h-48 space-y-2 overflow-y-auto">
        {rows === null ? <li className="text-sm text-muted">{t("Cargando…")}</li> : null}
        {load.status === "ready" && load.rows.length === 0 ? (
          <li className="text-sm text-muted">{t("Nadie ha firmado todavía.")}</li>
        ) : null}
        {rows?.map((row) => (
          <li key={row.id} className="rounded-md border border-line px-3 py-2 text-sm">
            <span className="font-medium">{row.signerName}</span>
            <span className="text-muted">
              {" · "}
              {statusLabel(row.status, row.stale)}
            </span>
            <span className="mt-0.5 block text-xs text-faint">
              {t("Pedida por {0}", { 0: row.requestedByName })}
              {" · "}
              {formatWhen(row.decidedAt ?? row.requestedAt)}
              {row.page ? ` · ${t("Página {n}", { n: row.page })}` : ""}
            </span>
            {actions ? <RowActions row={row} load={load} actions={actions} /> : null}
          </li>
        ))}
      </ul>
      {load.canRequest ? (
        <p className="mt-3 text-sm text-muted">
          {t(
            "Haz clic en la página para poner el recuadro de firma, o arrástralo para darle otro tamaño. Luego elige a quién corresponde.",
          )}
        </p>
      ) : null}
      {load.status === "error" ? (
        <p className="mt-3 text-sm text-danger">{t("No se pudieron leer las firmas.")}</p>
      ) : null}
      {load.status === "denied" ? (
        <p className="mt-3 text-sm text-danger">
          {t("Sin acceso a las firmas de este documento.")}
        </p>
      ) : null}
      <div className="mt-4 flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated hover:text-fg"
        >
          {t("Cerrar")}
        </button>
      </div>
    </Modal>
  );
}

/**
 * PDF signature status and, for editors, rectangle placement controls. Every state is visible:
 * loading, a failed request (with retry), refused access, no signatures, and the counts.
 */
export function SignatureBar({
  docId,
  shareId,
  load,
  placing = false,
  onPlace,
  onOpenCopy,
  actions,
}: {
  docId: string;
  shareId?: string;
  load: SignatureLoad;
  placing?: boolean;
  onPlace?: () => void;
  onOpenCopy?: (copy: SigningCopy) => void;
  actions?: SignatureListActions;
}) {
  // Opened here rather than through the vault's dialogs: the bar also shows outside the vault.
  const [open, setOpen] = useState(false);
  const rows = load.rows;
  const mine = rows.find((row) => row.mine && row.status === "pending");
  const signed = rows.filter((row) => row.status === "signed").length;
  const pending = rows.filter((row) => row.status === "pending").length;

  return (
    <div
      data-ui="pdf-signatures"
      data-state={load.status}
      className="flex min-w-0 items-center gap-1 text-xs"
    >
      <button
        type="button"
        aria-label={t("Firmas")}
        title={t("Firmas")}
        onClick={() => setOpen(true)}
        className="flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 font-medium text-fg hover:bg-elevated"
      >
        <BadgeCheck className="size-4 text-muted" />
        <span className="compact:hidden">{t("Firmas")}</span>
        {rows.length > 0 ? (
          <span className="hidden tabular-nums compact:inline">
            {signed}/{rows.length}
          </span>
        ) : null}
      </button>
      {load.status === "loading" ? (
        <span className="truncate text-muted compact:hidden">{t("Cargando…")}</span>
      ) : null}
      {load.status === "denied" ? (
        <span className="truncate text-muted compact:hidden">
          {t("Sin acceso a las firmas de este documento.")}
        </span>
      ) : null}
      {load.status === "error" ? (
        <>
          <span className="truncate text-danger">{t("No se pudieron leer las firmas.")}</span>
          <button
            type="button"
            onClick={() => void loadSignatures(docId, shareId)}
            className="h-8 shrink-0 rounded-md px-2 text-muted hover:bg-elevated hover:text-fg"
          >
            {t("Reintentar")}
          </button>
        </>
      ) : null}
      {load.status === "ready" ? (
        <span className="truncate text-muted compact:hidden">
          {t(...signedText(signed))}
          {pending > 0 ? ` · ${t(...pendingText(pending))}` : ""}
        </span>
      ) : null}
      {mine ? (
        <span
          title={t("Sube una imagen o un certificado .p12 en el recuadro.")}
          className="min-w-0 shrink-[4] truncate text-muted compact:hidden"
        >
          {t("Sube una imagen o un certificado .p12 en el recuadro.")}
        </span>
      ) : null}
      {load.copy && onOpenCopy ? (
        <button
          type="button"
          data-ui="signing-copy"
          title={t("Abrir «{0}»", { 0: load.copy.title })}
          onClick={() => load.copy && onOpenCopy(load.copy)}
          className="h-8 min-w-12 truncate rounded-md px-2 text-accent hover:bg-elevated"
        >
          {t("Abrir «{0}»", { 0: load.copy.title })}
        </button>
      ) : null}
      {load.canRequest && onPlace ? (
        <button
          type="button"
          aria-label={placing ? t("Cancelar espacio") : t("Añadir espacio de firma")}
          title={placing ? t("Cancelar espacio") : t("Añadir espacio de firma")}
          onClick={onPlace}
          className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 ${placing ? "bg-accent text-accent-fg" : "text-muted hover:bg-elevated hover:text-fg"}`}
        >
          <Signature className="size-4" />
          <span className="compact:hidden">
            {placing ? t("Cancelar espacio") : t("Añadir espacio de firma")}
          </span>
        </button>
      ) : null}
      {/* Out of the toolbar, which may keep what is fixed inside its own box. */}
      {open
        ? createPortal(
            <SignatureDialog
              docId={docId}
              shareId={shareId}
              onClose={() => setOpen(false)}
              actions={
                actions && {
                  // Closed first: the action may open its own confirmation.
                  onReject: (id) => {
                    setOpen(false);
                    actions.onReject(id);
                  },
                  onRemove: (id) => {
                    setOpen(false);
                    actions.onRemove(id);
                  },
                }
              }
            />,
            document.body,
          )
        : null}
    </div>
  );
}

function RowActions({
  row,
  load,
  actions,
}: {
  row: SignatureLoad["rows"][number];
  load: SignatureLoad;
  actions: SignatureListActions;
}) {
  const can = boxActions(row, { canPlace: load.canRequest, isOwner: load.isOwner });
  if (!can.reject && !can.remove) return null;
  return (
    <span className="mt-1.5 flex justify-end gap-1">
      {can.reject ? (
        <button
          type="button"
          onClick={() => actions.onReject(row.id)}
          className="h-8 rounded-md px-2 text-xs text-muted hover:bg-elevated hover:text-fg"
        >
          {t("Rechazar firma")}
        </button>
      ) : null}
      {can.remove ? (
        <button
          type="button"
          onClick={() => actions.onRemove(row.id)}
          className="h-8 rounded-md px-2 text-xs text-muted hover:bg-elevated hover:text-fg"
        >
          {t("Quitar")}
        </button>
      ) : null}
    </span>
  );
}

/** Personal-root list of documents awaiting the user's signature. */
export function PendingSignatures({ onOpenNote }: { onOpenNote: (id: string) => void }) {
  const [items, setItems] = useState<Awaited<ReturnType<typeof myPendingSignatures>>>([]);
  useEffect(() => {
    void myPendingSignatures()
      .then(setItems)
      .catch(() => setItems([]));
  }, []);
  if (items.length === 0) return null;
  const open = async (item: (typeof items)[number]) => {
    if (!item.shareId) {
      onOpenNote(item.docId);
      return;
    }
    const tree = await fetchSharedTree(item.shareId).catch(() => null);
    if (tree) useSharedView.getState().openShared(tree, item.docId);
  };
  return (
    <section className="mb-8">
      <h2 className="text-xs font-semibold tracking-wider text-muted uppercase">
        {t("Firmas pendientes")}
      </h2>
      <ul className="mt-2 overflow-hidden rounded-lg border border-line bg-surface">
        {items.map((item) => (
          <li key={item.id} className="border-b border-line last:border-b-0">
            <button
              type="button"
              onClick={() => void open(item)}
              className="flex min-h-12 w-full items-center gap-3 px-4 text-left hover:bg-elevated"
            >
              <span className="min-w-0 flex-1 truncate text-sm">{item.title}</span>
              <span className="shrink-0 text-xs text-faint">
                {t("{0} te pidió firmar", { 0: item.requester })}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function statusLabel(status: string, stale: boolean): string {
  if (status === "signed") return stale ? t("Firmada · el documento cambió después") : t("Firmada");
  if (status === "declined") return t("Rechazada");
  return t("Pendiente");
}

function formatWhen(ms: number): string {
  return new Intl.DateTimeFormat(intl(), {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));
}
