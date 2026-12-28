import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PRIMARY } from "@/app/projects/look";
import { QUIET } from "@/app/projects/setup";
import { failed } from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { deskTicketOpen } from "@/server/desk.functions";
import type { Queue } from "@/server/desk/queues";
import { Labeled } from "../parts";
import { Actions, Alert } from "../setup/Bits";

/** Writing down what somebody asked for by phone or in person. */
export function NewTicket({
  queues,
  onClose,
  onMade,
}: {
  queues: Queue[];
  onClose: () => void;
  onMade: (ref: string) => void;
}) {
  const [queueId, setQueueId] = useState(queues[0]!.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const of = (name: string) => String(form.get(name) ?? "");
    setBusy(true);
    const answer = await deskTicketOpen({
      data: {
        queueId,
        email: of("email"),
        name: of("name"),
        title: of("title"),
        description: of("description"),
      },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) {
      onClose();
      onMade(answer.ref);
    } else setError(failed(answer).error);
  };
  return (
    <Modal title={t("Nuevo ticket")} onClose={onClose} keepOpen>
      <form data-ui="ticket-form" onSubmit={(event) => void save(event)} className="grid gap-4">
        {queues.length > 1 ? (
          <Labeled label={t("Cola")}>
            <Select value={queueId} onChange={setQueueId}>
              {queues.map((queue) => (
                <option key={queue.id} value={queue.id}>
                  {queue.name}
                </option>
              ))}
            </Select>
          </Labeled>
        ) : null}
        <Labeled label={t("Correo de quien lo pide")}>
          <input name="email" type="email" required maxLength={254} autoFocus className={FIELD} />
        </Labeled>
        <Labeled label={t("Su nombre (opcional)")}>
          <input name="name" maxLength={120} className={FIELD} />
        </Labeled>
        <Labeled label={t("Qué pide")}>
          <input name="title" required maxLength={500} className={FIELD} />
        </Labeled>
        <Labeled label={t("Descripción")}>
          <textarea name="description" maxLength={50_000} className={AREA} />
        </Labeled>
        <Alert text={error} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy} className={PRIMARY}>
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}
