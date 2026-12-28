import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PRIMARY } from "@/app/projects/look";
import { QUIET } from "@/app/projects/setup";
import { failed } from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { deskQueueSave } from "@/server/desk.functions";
import type { Queue, readQueues } from "@/server/desk/queues";
import { Labeled } from "../parts";
import { Actions, Alert, Check, Checks } from "../setup/Bits";

type Desk = Awaited<ReturnType<typeof readQueues>>;

/** Where a queue takes requests from, and what they become. */
export function QueueDialog({
  projectId,
  queue,
  desk,
  onClose,
  onDone,
}: {
  projectId: string;
  queue: Queue | null;
  desk: Desk;
  onClose: () => void;
  onDone: () => void;
}) {
  const { types, teams, mailboxes } = desk;
  const [name, setName] = useState(queue?.name ?? "");
  const [typeId, setTypeId] = useState(
    queue?.typeId ??
      types.find((one) => one.id === "request")?.id ??
      types.find((one) => one.id === "incident")?.id ??
      types[0]?.id ??
      "",
  );
  const [teamId, setTeamId] = useState(queue?.teamId ?? "");
  const [mailbox, setMailbox] = useState(queue?.mailAccountId ?? "");
  const [authserv, setAuthserv] = useState(queue?.authserv ?? "");
  const [portal, setPortal] = useState(queue?.portal ?? false);
  const [slug, setSlug] = useState(queue?.slug ?? "");
  const [intro, setIntro] = useState(queue?.intro ?? "");
  const [asked, setAsked] = useState<string[]>(queue?.portalFields ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fields = types.find((one) => one.id === typeId)?.fields ?? [];
  // The mailbox of whoever saved it before; whoever saves it now gives one of theirs.
  const others = Boolean(mailbox) && !mailboxes.some((one) => one.id === mailbox);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const answer = await deskQueueSave({
      data: {
        projectId,
        ...(queue ? { id: queue.id } : {}),
        name,
        typeId,
        teamId: teamId || null,
        mailAccountId: mailbox || null,
        authserv,
        portal,
        slug,
        intro,
        portalFields: asked.filter((id) => fields.some((field) => field.id === id)),
      },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onDone();
    else setError(failed(answer).error);
  };
  return (
    <Modal title={queue ? queue.name : t("Nueva cola")} onClose={onClose} keepOpen>
      <form data-ui="queue-form" onSubmit={(event) => void save(event)} className="grid gap-4">
        <Labeled label={t("Nombre")}>
          <input
            autoFocus
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("De qué tipo son los paquetes")}>
          <Select value={typeId} onChange={setTypeId}>
            {types.map((one) => (
              <option key={one.id} value={one.id}>
                {t(one.name)}
              </option>
            ))}
          </Select>
        </Labeled>
        {teams.length ? (
          <Labeled label={t("Equipo que atiende")}>
            <Select value={teamId} onChange={setTeamId}>
              <option value="">{t("Ningún equipo")}</option>
              {teams.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </Select>
          </Labeled>
        ) : null}
        <Labeled label={t("Buzón")}>
          <Select value={mailbox} onChange={setMailbox}>
            <option value="">{t("Ninguno")}</option>
            {others ? <option value={mailbox}>{queue?.address}</option> : null}
            {mailboxes.map((one) => (
              <option key={one.id} value={one.id}>
                {one.email}
              </option>
            ))}
          </Select>
        </Labeled>
        <p className="text-xs text-muted">
          {mailbox
            ? t(
                "Todo lo que llegue desde ahora a su bandeja de entrada será un ticket, y lo leerá quien vea el proyecto. No uses tu buzón personal.",
              )
            : t("Son los que tienes en Correo. Sin buzón, las respuestas salen del de Grafito.")}
        </p>
        {mailbox ? (
          <>
            <Labeled label={t("Servidor que comprueba a los remitentes (opcional)")}>
              <input
                value={authserv}
                maxLength={253}
                spellCheck={false}
                placeholder="mx.ejemplo.org"
                onChange={(event) => setAuthserv(event.target.value)}
                className={FIELD}
              />
            </Labeled>
            <p className="text-xs text-muted">
              {t(
                "En el origen de un correo recibido, el nombre que sigue a Authentication-Results. Sin él, los remitentes quedan sin comprobar y no reciben correos automáticos.",
              )}
            </p>
          </>
        ) : null}
        <Check
          label={t("Con un portal para pedir sin cuenta")}
          checked={portal}
          onChange={setPortal}
          hint={t("Cualquiera con el enlace puede pedir algo, después de confirmar su correo.")}
        />
        {portal ? (
          <>
            <Labeled label={t("Dirección del portal: /desk/…")}>
              <input
                required
                value={slug}
                minLength={3}
                maxLength={60}
                spellCheck={false}
                onChange={(event) => setSlug(event.target.value)}
                className={FIELD}
              />
            </Labeled>
            <Labeled label={t("Texto de bienvenida (opcional)")}>
              <textarea
                value={intro}
                maxLength={2000}
                onChange={(event) => setIntro(event.target.value)}
                className={AREA}
              />
            </Labeled>
            {fields.length ? (
              <Checks
                legend={t("Además del asunto y la descripción, pregunta")}
                options={fields.map((field) => ({ id: field.id, label: t(field.name) }))}
                chosen={asked}
                onChange={setAsked}
              />
            ) : null}
          </>
        ) : null}
        <p className="text-xs text-muted">
          {t("Lo que entra se crea con tu acceso: si dejas de dirigir el proyecto, se para.")}
        </p>
        <Alert text={error} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !name.trim() || !typeId} className={PRIMARY}>
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}
