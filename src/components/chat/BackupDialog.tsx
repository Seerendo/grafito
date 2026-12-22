import { useCallback, useEffect, useState } from "react";
import { saveCopy, type Saved } from "@/app/chat/backup";
import { useKeys } from "@/app/chat/keys";
import { intl, t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import type { Conversation } from "@/domain/chat";
import type { BackupState } from "@/server/chat-backup";
import { chatBackup, chatChangeBackup } from "@/server/chat.functions";

const MAIN =
  "h-10 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50";

/** Save a copy of a conversation, ask to be let, or answer those who asked. */
export function BackupDialog({
  conversation,
  onClose,
}: {
  conversation: Conversation;
  onClose: () => void;
}) {
  const { id, name, kind } = conversation;
  const locked = useKeys((state) => state.status === "locked");
  const [state, setState] = useState<BackupState | null>(null);
  const [read, setRead] = useState<number | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const load = useCallback(async () => {
    const answer = await chatBackup({ data: { conversationId: id } }).catch(() => null);
    if (answer?.ok) setState(answer.state);
    else toast(t(answer?.error ?? "No se pudo completar."), "danger");
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  const change = async (what: { do: "ask" } | { do: "answer"; userId: string; yes: boolean }) => {
    const answer = await chatChangeBackup({ data: { conversationId: id, what } }).catch(() => null);
    if (!answer?.ok) toast(t(answer?.error ?? "No se pudo completar."), "danger");
    await load();
  };
  const save = async () => {
    setRead(0);
    const answer = await saveCopy(conversation, setRead);
    setRead(null);
    if (typeof answer === "string") toast(t(answer), "danger");
    else setSaved(answer);
  };
  return (
    <Modal title={t("Copia de «{0}»", { 0: name || t("Cuenta eliminada") })} onClose={onClose}>
      <div data-ui="chat-backup" className="flex flex-col gap-4 text-sm">
        {!state ? (
          <p className="text-faint">{t("Cargando…")}</p>
        ) : saved ? (
          <p role="status">
            {saved.messages
              ? t("Guardada en «Copias del chat»: {0} mensajes.", { 0: saved.messages })
              : t("No hay mensajes que guardar.")}
            {saved.locked
              ? ` ${t("{0} no se pudieron abrir en este navegador.", { 0: saved.locked })}`
              : ""}
          </p>
        ) : state.may ? (
          <>
            <p className="text-muted">
              {t(
                "Se guarda en tu Carpeta Personal como una nota, con el texto de todos los mensajes y los nombres de los archivos.",
              )}{" "}
              {kind === "space"
                ? ""
                : t("La nota no va cifrada de punto a punto, como el resto de tus notas.")}
            </p>
            {locked && kind !== "space" ? (
              <p className="text-danger">
                {t(
                  "Sin tu código de recuperación, los mensajes cifrados no se podrán leer en la copia.",
                )}
              </p>
            ) : null}
            {state.until ? (
              <p className="text-faint">
                {t("Autorizado hasta el {0}.", {
                  0: new Date(state.until).toLocaleDateString(intl(), { dateStyle: "medium" }),
                })}
              </p>
            ) : null}
          </>
        ) : (
          <p className="text-muted">
            {state.asked
              ? t("Ya lo pediste. Te avisará la campana cuando lo autoricen.")
              : kind === "space"
                ? t(
                    "Para guardar una copia tiene que autorizarlo quien administra el espacio de trabajo.",
                  )
                : t("Para guardar una copia tiene que autorizarlo quien administra el grupo.")}
          </p>
        )}
        {state?.requests.length ? (
          <section>
            <h3 className="mb-1 font-medium">{t("Piden guardar una copia")}</h3>
            <ul className="divide-y divide-line rounded-md border border-line">
              {state.requests.map((one) => (
                <li key={one.userId} className="flex items-center gap-2 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate">{one.name}</span>
                  <button
                    type="button"
                    aria-label={t("Rechazar a {0}", { 0: one.name })}
                    onClick={() => void change({ do: "answer", userId: one.userId, yes: false })}
                    className="h-9 rounded-md px-3 text-muted hover:bg-elevated hover:text-fg"
                  >
                    {t("Rechazar")}
                  </button>
                  <button
                    type="button"
                    aria-label={t("Autorizar a {0}", { 0: one.name })}
                    onClick={() => void change({ do: "answer", userId: one.userId, yes: true })}
                    className="h-9 rounded-md border border-line px-3 text-fg hover:bg-elevated"
                  >
                    {t("Autorizar")}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <div className="flex justify-end gap-2">
          {saved ? (
            <button type="button" onClick={onClose} className={MAIN}>
              {t("Listo")}
            </button>
          ) : state?.may ? (
            <button
              type="button"
              disabled={read !== null}
              onClick={() => void save()}
              className={MAIN}
            >
              {read === null ? t("Guardar copia") : t("Guardando… {0} mensajes", { 0: read })}
            </button>
          ) : state && !state.asked ? (
            <button type="button" onClick={() => void change({ do: "ask" })} className={MAIN}>
              {t("Pedir autorización")}
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
