import { useEffect, useMemo, useRef, useState } from "react";
import { fetchSharedTree } from "@/app/shared-open";
import { useSharedView } from "@/app/shared-view";
import { useVault } from "@/app/vault/store";
import { syncVault } from "@/app/vault/sync";
import { useSignatures } from "@/app/signatures";
import { BlankSignature, transparentSignature } from "@/app/signature-image";
import { signatureBoxes, signedMark as markOf } from "@/domain/signature-view";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import {
  answerSignature,
  placeSignature,
  rejectSignature,
  removeSignature,
  signPdf,
  signaturePeople,
} from "@/server/signature.functions";
import { PdfView, type PdfViewProps } from "./PdfView";
import { SignatureBar } from "./SignatureDialog";

type Box = { page: number; x: number; y: number; w: number; h: number };

/**
 * Signed-in PDF signatures. Editors place rectangles; each signer supplies an image that is
 * stamped and discarded.
 */
export function PdfSignatures({
  notes,
  ...pdf
}: PdfViewProps & { notes: { docId: string; shareId?: string } }) {
  const docId = notes.docId;
  const shareId = notes.shareId;
  const [version, setVersion] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const [placing, setPlacing] = useState(false);
  const [draft, setDraft] = useState<Box | null>(null);
  const [people, setPeople] = useState<
    { id: string; name: string; loginName: string; self?: boolean; signed?: boolean }[] | null
  >(null);
  const [picked, setPicked] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const signing = useRef<string | null>(null);
  const signedMark = useRef<{ docId: string; mark: string }>({ docId: "", mark: "" });
  const [certificate, setCertificate] = useState<{ id: string; data: string } | null>(null);
  const [password, setPassword] = useState("");
  const [rejecting, setRejecting] = useState<string | null>(null);
  const load = useSignatures(docId, shareId, { poll: true, version });
  const boxes = useMemo(() => signatureBoxes(load.rows), [load.rows]);
  const canPlace = load.canRequest;

  useEffect(() => {
    if (!placing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setPlacing(false);
      setError("");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [placing]);

  /**
   * After a local stamp, removal or rejection, the next rows carry a new signed mark: record it
   * now, so the mark watcher below does not load the PDF a second time.
   */
  const expectMark = (id: string, signed: boolean) => {
    const rows = load.rows.map((row) =>
      row.id === id ? { ...row, status: signed ? "signed" : "pending" } : row,
    );
    signedMark.current = { docId, mark: markOf(rows) };
  };

  const refreshFile = async () => {
    setReloadKey(Date.now());
    if (!shareId) {
      const owner = useVault.getState().owner;
      if (owner) await syncVault(owner);
      return;
    }
    const tree = await fetchSharedTree(shareId, true).catch(() => null);
    const view = useSharedView.getState();
    if (tree && view.tree?.share.id === shareId && view.docId === docId)
      view.openShared(tree, docId);
  };

  // A stamp made elsewhere (another person or session) changes the PDF: load it again.
  const mark = load.status === "ready" ? markOf(load.rows) : null;
  useEffect(() => {
    if (mark === null) return;
    const previous = signedMark.current;
    signedMark.current = { docId, mark };
    if (previous.docId === docId && previous.mark !== mark) void refreshFile();
    // refreshFile reads the current share and document when it runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, mark]);

  /** Signing happens on a copy of the PDF: open it when it is not this one. */
  const openCopy = async (copy: { docId: string; shareId: string | null }) => {
    if (!copy.shareId) {
      const owner = useVault.getState().owner;
      if (owner) await syncVault(owner);
      pdf.onOpen?.(copy.docId);
      return;
    }
    const view = useSharedView.getState();
    if (!view.tree) {
      // The page of a shared document, outside the desktop.
      window.location.assign(`/shared/${encodeURIComponent(copy.shareId)}`);
      return;
    }
    const tree = await fetchSharedTree(copy.shareId, true).catch(() => null);
    if (tree) view.openShared(tree, copy.docId);
  };

  const assign = async () => {
    if (!draft || !picked) {
      setError(t("Elige quién firma en este espacio"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await placeSignature({ data: { docId, shareId, userId: picked, box: draft } });
      if (!result.ok) {
        const who = "who" in result ? result.who : undefined;
        setError(who ? t(result.error, { 0: who }) : t(result.error));
        return;
      }
      setDraft(null);
      setPlacing(false);
      setPicked("");
      setVersion((value) => value + 1);
      if (result.docId !== docId) await openCopy(result);
    } catch {
      setError(t("No se pudieron pedir las firmas."));
    } finally {
      setBusy(false);
    }
  };

  const signWith = async (payload: {
    id: string;
    image?: string;
    p12?: string;
    password?: string;
  }) => {
    setError("");
    setBusy(true);
    try {
      const result = await signPdf({ data: { ...payload, shareId } });
      if (!result.ok) {
        setError(t(result.error));
        return;
      }
      setCertificate(null);
      setPassword("");
      if (result.docId !== docId) {
        setVersion((value) => value + 1);
        await openCopy(result);
        return;
      }
      expectMark(payload.id, true);
      setVersion((value) => value + 1);
      await refreshFile();
    } catch {
      setError(t("No se pudo estampar la firma en el PDF."));
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (file: File | undefined) => {
    const id = signing.current;
    signing.current = null;
    if (!file || !id) return;
    setError("");
    try {
      const data = await fileToBase64(file);
      if (isCertificateFile(file)) {
        setPassword("");
        setCertificate({ id, data });
        return;
      }
      // A photo or scan on paper becomes a transparent PNG cut to its strokes.
      const image = await transparentSignature(file).catch((failure: unknown) => {
        if (failure instanceof BlankSignature) return null;
        return data;
      });
      if (image === null) {
        setError(t("Esa imagen está en blanco: no se vería en la página."));
        return;
      }
      await signWith({ id, image });
    } catch {
      setError(t("No se pudo estampar la firma en el PDF."));
    }
  };

  /** What went wrong with this rectangle goes with it. */
  const closeDraft = () => {
    setDraft(null);
    setError("");
  };

  const closeCertificate = () => {
    setCertificate(null);
    setPassword("");
    setError("");
  };

  const decline = async (id: string) => {
    setError("");
    const result = await answerSignature({ data: { id, status: "declined" } }).catch(() => null);
    if (!result?.ok) setError(t(result?.error ?? "No se pudo registrar la firma."));
    else setVersion((value) => value + 1);
  };

  const remove = async (id: string) => {
    setError("");
    const result = await removeSignature({ data: { docId, shareId, signatureId: id } }).catch(
      () => null,
    );
    if (!result?.ok) {
      setError(t(result?.error ?? "No se pudo registrar la firma."));
      return;
    }
    expectMark(id, false);
    setVersion((value) => value + 1);
    // The server can revert a stamp that the local rows still list as pending.
    await refreshFile();
  };

  const reject = async (id: string) => {
    setError("");
    setBusy(true);
    try {
      const result = await rejectSignature({ data: { docId, shareId, signatureId: id } });
      if (!result.ok) {
        setError(t(result.error));
        return;
      }
      setRejecting(null);
      expectMark(id, false);
      setVersion((value) => value + 1);
      if (result.reverted) await refreshFile();
    } catch {
      setError(t("No se pudo rechazar la firma."));
    } finally {
      setBusy(false);
    }
  };
  const rejectingRow = rejecting ? load.rows.find((row) => row.id === rejecting) : undefined;

  const needle = query.trim().toLowerCase();
  const shown = (people ?? []).filter(
    (person) =>
      !needle ||
      person.name.toLowerCase().includes(needle) ||
      person.loginName.toLowerCase().includes(needle),
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {placing ? (
        <p className="shrink-0 px-4 py-1.5 text-xs text-muted">
          {t(
            "Haz clic en la página para poner el recuadro de firma, o arrástralo para darle otro tamaño. Luego elige a quién corresponde.",
          )}
        </p>
      ) : null}
      {error ? <p className="shrink-0 px-4 py-1 text-xs text-danger">{error}</p> : null}
      <div className="min-h-0 flex-1">
        <PdfView
          {...pdf}
          flush
          tools={
            <SignatureBar
              docId={docId}
              shareId={shareId}
              load={load}
              placing={placing}
              onPlace={() => {
                setError("");
                setPlacing((value) => !value);
              }}
              onOpenCopy={(copy) => void openCopy(copy)}
              actions={{
                onReject: (id) => {
                  setError("");
                  setRejecting(id);
                },
                onRemove: (id) => void remove(id),
              }}
            />
          }
          notes={notes}
          reloadKey={reloadKey}
          signatures={{
            placing,
            canPlace,
            isOwner: load.isOwner,
            boxes,
            onDrawn: (box) => {
              setDraft(box);
              setPicked("");
              setQuery("");
              setError("");
              setPeople(null);
              void signaturePeople({ data: { docId, shareId } })
                .then(setPeople)
                .catch(() => setPeople([]));
            },
            onSign: (id) => {
              signing.current = id;
              fileRef.current?.click();
            },
            onDecline: (id) => void decline(id),
            onRemove: (id) => void remove(id),
            onReject: (id) => {
              setError("");
              setRejecting(id);
            },
          }}
        />
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,.png,.jpg,.jpeg,.p12,.pfx,application/x-pkcs12"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          void onFile(file);
        }}
      />
      {draft ? (
        <Modal title={t("Elige quién firma en este espacio")} onClose={closeDraft}>
          <p className="text-sm text-muted">
            {t(
              "Cada persona firma en su recuadro con una imagen o con un certificado .p12. El certificado dibuja un QR y el nombre. La imagen, el certificado y la contraseña se usan una sola vez y no se guardan.",
            )}
          </p>
          <div className="mt-3">
            <SearchField value={query} onChange={setQuery} placeholder={t("Buscar persona")} />
            <ul className="mt-2 max-h-48 overflow-y-auto rounded-md border border-line">
              {people === null ? (
                <li className="px-3 py-3 text-sm text-muted">{t("Cargando…")}</li>
              ) : null}
              {people && people.length === 0 ? (
                <li className="px-3 py-3 text-sm text-muted">
                  {t("Nadie con acceso a este documento.")}
                </li>
              ) : null}
              {people && people.length > 0 && shown.length === 0 ? (
                <li className="px-3 py-3 text-sm text-muted">{t("Ningún usuario coincide.")}</li>
              ) : null}
              {shown.map((person) => {
                const on = picked === person.id;
                return (
                  <li key={person.id}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={on}
                      disabled={person.signed}
                      onClick={() => setPicked(person.id)}
                      className="flex h-11 w-full items-center gap-3 px-3 text-left text-sm hover:bg-elevated disabled:opacity-60 disabled:hover:bg-transparent"
                    >
                      <span
                        className={`grid size-4 place-items-center rounded-full border ${on ? "border-accent bg-accent" : "border-line"}`}
                      />
                      <span className="min-w-0 flex-1 truncate">{person.name}</span>
                      {person.self ? (
                        <span className="shrink-0 text-xs text-accent">{t("Tú")}</span>
                      ) : null}
                      {person.signed ? (
                        <span className="shrink-0 text-xs text-muted">{t("Ya firmó")}</span>
                      ) : null}
                      {person.loginName ? (
                        <span className="shrink-0 text-xs text-faint">{person.loginName}</span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={closeDraft}
              className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated"
            >
              {t("Cancelar")}
            </button>
            <button
              type="button"
              disabled={busy || !picked}
              onClick={() => void assign()}
              className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-60"
            >
              {busy ? t("Guardando…") : t("Asignar")}
            </button>
          </div>
        </Modal>
      ) : null}
      {rejecting ? (
        <Modal title={t("Rechazar firma")} onClose={() => setRejecting(null)}>
          <p className="text-sm text-muted">
            {t(
              "La firma de {0} se quita de su recuadro y el recuadro vuelve a quedar pendiente. Si el PDF no cambió después de firmar, se guarda como una versión nueva sin la firma.",
              { 0: rejectingRow?.signerName ?? "" },
            )}
          </p>
          {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRejecting(null)}
              className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated"
            >
              {t("Cancelar")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void reject(rejecting)}
              className="h-11 rounded-md bg-danger px-4 text-sm font-medium text-white disabled:opacity-60"
            >
              {busy ? t("Guardando…") : t("Rechazar firma")}
            </button>
          </div>
        </Modal>
      ) : null}
      {certificate ? (
        <Modal title={t("Contraseña del certificado")} onClose={closeCertificate}>
          <p className="text-sm text-muted">
            {t(
              "El certificado y su contraseña se usan una sola vez para firmar este PDF y no se guardan. Descarga el PDF para comprobar la firma en el lector.",
            )}
          </p>
          <form
            className="mt-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) void signWith({ id: certificate.id, p12: certificate.data, password });
            }}
          >
            <label className="mb-1 block text-xs text-muted" htmlFor="p12-password">
              {t("Contraseña")}
            </label>
            <input
              id="p12-password"
              type="password"
              autoFocus
              autoComplete="off"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="h-11 w-full rounded-md border border-line bg-inset px-3 text-sm outline-none"
            />
            {error ? <p className="mt-2 text-sm text-danger">{error}</p> : null}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeCertificate}
                className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated"
              >
                {t("Cancelar")}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-60"
              >
                {busy ? t("Guardando…") : t("Firmar")}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}

function isCertificateFile(file: File): boolean {
  return (
    /\.(p12|pfx)$/i.test(file.name) ||
    file.type === "application/x-pkcs12" ||
    file.type === "application/pkcs12"
  );
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}
