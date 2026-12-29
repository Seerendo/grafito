import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, PLAIN, PRIMARY } from "@/app/projects/look";
import { failed, useSecretCheck } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { packageComment } from "@/server/packages.functions";
import { Labeled } from "../projects/parts";
import { FindPackage } from "../projects/work/PackageParts";

type Target = { id: string; ref: string; title: string };

/** A comment of a package written from the chat: from a message, or new. */
export function ToPackage({
  to,
  text = "",
  onClose,
}: {
  /** Which one; without it, it is looked for. */
  to?: Target;
  text?: string;
  onClose: () => void;
}) {
  const [target, setTarget] = useState<Target | null>(to ?? null);
  const [body, setBody] = useState(text);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const secret = useSecretCheck();
  const go = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !target || !body.trim()) return;
    if (!(await secret.check([body], "send"))) return;
    setBusy(true);
    const answer = await packageComment({
      data: { id: target.id, body: body.trim(), mentions: [] },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return setTrouble(failed(answer).error);
    toast(t("Comentario añadido a {0}", { 0: target.ref }));
    onClose();
  };
  return (
    <Modal
      title={target ? t("Comentar en {0}", { 0: target.ref }) : t("Añadir a una tarea")}
      onClose={onClose}
      keepOpen
    >
      <form onSubmit={(event) => void go(event)} data-ui="chat-to-work" className="grid gap-4">
        {target ? (
          <p className="flex min-w-0 items-center gap-3 text-sm">
            <span className="min-w-0 flex-1 truncate" title={target.title}>
              {target.title}
            </span>
            {to ? null : (
              <button type="button" onClick={() => setTarget(null)} className={PLAIN}>
                {t("Elegir otra")}
              </button>
            )}
          </p>
        ) : (
          <FindPackage label={t("Buscar por título o referencia")} onPick={setTarget} />
        )}
        <Labeled label={t("Comentario")}>
          <textarea
            autoFocus={Boolean(to)}
            value={body}
            maxLength={50_000}
            onChange={(event) => setBody(event.target.value)}
            className={AREA}
          />
        </Labeled>
        {text ? <OutOfChat /> : null}
        {trouble ? (
          <p role="alert" className="text-sm text-danger">
            {t(trouble)}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !target || !body.trim()} className={PRIMARY}>
            {t("Comentar")}
          </button>
        </div>
      </form>
      {secret.element}
    </Modal>
  );
}

/** What is said between a few, once in a package, is read by all who see it. */
export const OutOfChat = () => (
  <p className="text-xs text-muted">
    {t("Este texto sale del chat: lo leerá quien pueda ver la tarea.")}
  </p>
);
