import { useCallback, useEffect, useState } from "react";
import { intl, t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { expiryAt, utcDay, type ExpiryChoice } from "@/domain/access-window";
import { appLink, appPublish, appUnpublish } from "@/server/app-link.functions";
import { AccessTrail, ExpiryField } from "./AccessWindow";
import { copyText } from "@/lib/clipboard";

type State = Extract<Awaited<ReturnType<typeof appLink>>, { ok: true }>;

const day = (at: number) =>
  new Intl.DateTimeFormat(intl(), { dateStyle: "medium", timeStyle: "short" }).format(at);

/** Give an application a link anyone can use it with, and say what that shows. */
export function AppPublish({
  where,
  onClose,
  onChange,
}: {
  where: { docId: string; shareId?: string };
  onClose: () => void;
  onChange: (published: boolean) => void;
}) {
  const [state, setState] = useState<State | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [ending, setEnding] = useState(false);
  /** Untouched, the expiry stays as it is. */
  const [expiry, setExpiry] = useState<{ mode: ExpiryChoice; date: string } | null>(null);
  const { docId, shareId } = where;
  const load = useCallback(async () => {
    const result = await appLink({ data: { docId, ...(shareId ? { shareId } : {}) } }).catch(
      () => null,
    );
    if (result?.ok) setState(result);
    else setMessage(t(result?.error ?? "No se pudo abrir."));
  }, [docId, shareId]);
  useEffect(() => void load(), [load]);

  const run = async (act: () => Promise<{ ok: boolean; error?: string }>, published: boolean) => {
    setBusy(true);
    setMessage("");
    const result = await act().catch(() => null);
    if (result?.ok) {
      setExpiry(null);
      setEnding(false);
      setCopied(false);
      onChange(published);
      await load();
    } else setMessage(t(result?.error ?? "No se pudo guardar."));
    setBusy(false);
  };
  const publish = () => {
    if (expiry?.mode === "date" && !expiry.date) return setMessage(t("Elige una fecha."));
    const expiresAt = expiry ? expiryAt(expiry.mode, expiry.date, Date.now()) : undefined;
    void run(() => appPublish({ data: { ...where, ...(expiry ? { expiresAt } : {}) } }), true);
  };

  const link = state?.link;
  const href = link ? `${window.location.origin}/a/${link.token}` : "";
  const button = "h-11 rounded-md px-3 text-sm hover:bg-elevated disabled:opacity-50";
  return (
    <Modal title={t("Publicar la aplicación")} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <p className="text-muted">
          {t(
            "Con el enlace, cualquiera la abre sin cuenta, recorre sus páginas y filtra. No puede cambiar nada, y los datos son los que tengan las tablas en ese momento.",
          )}
        </p>
        {!state && !message ? <p className="text-muted">{t("Cargando…")}</p> : null}
        {link ? (
          <div className="rounded-md border border-accent/40 bg-accent/5 p-3">
            <p className="text-xs text-muted">
              {t("Publicada el {0}.", { 0: day(link.publishedAt) })}{" "}
              {link.expiresAt ? t("Caduca el {0}.", { 0: day(link.expiresAt) }) : t("No caduca")}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                readOnly
                value={href}
                aria-label={t("Enlace público")}
                onFocus={(event) => event.currentTarget.select()}
                className="h-10 min-w-40 flex-1 rounded-md border border-line bg-inset px-2 text-xs"
              />
              <button
                type="button"
                onClick={() => void copyText(href).then(setCopied)}
                className="h-10 rounded-md border border-line px-3"
              >
                {copied ? t("Enlace copiado") : t("Copiar")}
              </button>
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-10 items-center rounded-md border border-line px-3"
              >
                {t("Abrir")}
              </a>
            </div>
            {link.changed ? (
              <p role="status" className="mt-2">
                {t("La has cambiado desde entonces: el enlace enseña la de antes.")}
              </p>
            ) : null}
          </div>
        ) : null}
        {state ? (
          <>
            <div>
              <h3 className="font-medium">{t("Qué quedará a la vista")}</h3>
              <p className="text-xs text-muted">
                {t(
                  "Las filas de estas columnas, enteras: quien tenga el enlace puede verlas y descargarlas, aunque la página solo enseñe su total.",
                )}
              </p>
              <ul className="mt-2 max-h-44 space-y-1 overflow-y-auto rounded-md border border-line p-2">
                {state.shows.map(({ title, columns }, index) => (
                  <li key={index}>
                    <span className="font-medium">{title}</span>
                    <span className="text-muted">: {columns.join(", ") || "—"}</span>
                  </li>
                ))}
                {state.shows.length ? null : (
                  <li className="text-muted">{t("Ningún dato de tus tablas.")}</li>
                )}
              </ul>
              {state.closed.length ? (
                <p role="alert" className="mt-2 text-danger">
                  {t("Por su clasificación, no se pueden publicar: {0}.", {
                    0: state.closed.join(", "),
                  })}
                </p>
              ) : null}
              {state.foreign > 0 ? (
                <p role="alert" className="mt-2 text-danger">
                  {t(
                    "Muestra tablas que te comparten: solo se publica con las tuyas. Quítalas de las páginas para publicarla.",
                  )}
                </p>
              ) : null}
            </div>
            <ExpiryField
              mode={expiry?.mode ?? (link?.expiresAt ? "date" : "never")}
              date={expiry?.date ?? (link?.expiresAt ? utcDay(link.expiresAt) : "")}
              onChange={(mode, date) => setExpiry({ mode, date })}
            />
          </>
        ) : null}
        {message ? (
          <p role="alert" className="text-danger">
            {message}
          </p>
        ) : null}
        {state && (link || state.trail.periods.length) ? (
          <AccessTrail periods={state.trail.periods} events={state.trail.events} />
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          {link ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                ending ? void run(() => appUnpublish({ data: where }), false) : setEnding(true)
              }
              className={`${button} mr-auto text-danger`}
            >
              {ending ? t("Sí, dejar de publicar") : t("Dejar de publicar")}
            </button>
          ) : null}
          <button type="button" onClick={onClose} className={`${button} text-muted`}>
            {t("Cerrar")}
          </button>
          <button
            type="button"
            disabled={
              busy ||
              !state ||
              state.closed.length > 0 ||
              state.foreign > 0 ||
              Boolean(link && !link.changed && !expiry)
            }
            onClick={publish}
            className="h-11 rounded-md bg-accent px-4 font-medium text-accent-fg disabled:opacity-50"
          >
            {busy
              ? t("Guardando…")
              : !link
                ? t("Publicar")
                : link.changed
                  ? t("Publicar los cambios")
                  : t("Guardar")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
