import { useEffect, useState } from "react";
import { send } from "@/app/chat/store";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY } from "@/app/projects/look";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { quoteOf, type ChatMessage } from "@/domain/chat";
import { plainOf } from "@/domain/chat-format";
import { draftOf } from "@/domain/chat-work";
import { workPlaces } from "@/server/links.functions";
import { Labeled } from "../projects/parts";
import { NewPackage } from "../projects/work/NewPackage";
import { OutOfChat } from "./ToPackage";

type Place = { id: string; name: string; code: string; linked: boolean };
/** The project last chosen, for the next one. */
let before = "";

/** A package made from what somebody said: in which project, and then its own form, filled in. */
export function TaskFromMessage({
  message,
  mute,
  onClose,
}: {
  message: ChatMessage;
  /** Nothing can be written in the conversation. */
  mute: boolean;
  onClose: () => void;
}) {
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [me, setMe] = useState("");
  const [projectId, setProjectId] = useState("");
  const [tell, setTell] = useState(!mute);
  const [going, setGoing] = useState(false);
  const [trouble, setTrouble] = useState("");
  const { conversationId } = message;
  useEffect(() => {
    void workPlaces({ data: { conversationId } })
      .catch(() => null)
      .then((answer) => {
        if (!answer?.ok) return setTrouble(failed(answer).error);
        const { places: all } = answer;
        setMe(answer.me);
        setPlaces(all);
        const usual = all[0]?.linked ? undefined : all.find((one) => one.id === before);
        setProjectId((usual ?? all[0])?.id ?? "");
      });
  }, [conversationId]);
  if (going) {
    const { title, description } = draftOf(plainOf(message.text));
    const from = t("De un mensaje de {0} en el chat.", { 0: message.author });
    return (
      <NewPackage
        projectId={projectId}
        me={me}
        initial={{ title, description: description ? `${description}\n\n${from}` : from }}
        onClose={onClose}
        onMade={(ref) => {
          before = projectId;
          toast(t("Creada {0}", { 0: ref }));
          if (tell)
            send(conversationId, {
              text: t("Tarea creada: {0}", { 0: ref }),
              reply: quoteOf(message),
            });
          onClose();
        }}
      />
    );
  }
  return (
    <Modal title={t("Crear una tarea")} onClose={onClose}>
      <form
        data-ui="chat-new-task"
        onSubmit={(event) => {
          event.preventDefault();
          if (projectId) setGoing(true);
        }}
        className="grid gap-4"
      >
        <blockquote className="line-clamp-3 border-l-4 whitespace-pre-line border-line pl-2.5 text-sm text-muted">
          {plainOf(message.text)}
        </blockquote>
        {places?.length === 0 ? (
          <p className="text-sm text-muted">{t("No trabajas en ningún proyecto.")}</p>
        ) : (
          <Labeled label={t("Proyecto")}>
            <Select value={projectId} onChange={setProjectId}>
              {(places ?? []).map((one) => (
                <option key={one.id} value={one.id}>
                  {one.linked
                    ? t("{0} · {1} (el de este chat)", { 0: one.code, 1: one.name })
                    : `${one.code} · ${one.name}`}
                </option>
              ))}
            </Select>
          </Labeled>
        )}
        {mute ? null : (
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={tell}
              onChange={(event) => setTell(event.target.checked)}
              className="size-4 accent-accent"
            />
            {t("Responder al mensaje con la tarea creada")}
          </label>
        )}
        <OutOfChat />
        {trouble ? (
          <p role="alert" className="text-sm text-danger">
            {t(trouble)}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={!projectId} className={PRIMARY}>
            {t("Continuar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
