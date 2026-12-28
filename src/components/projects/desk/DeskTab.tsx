import { CircleAlert, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY, showTime } from "@/app/projects/look";
import { QUIET, SECTION, useSender } from "@/app/projects/setup";
import { failed, useWorkNews } from "@/app/projects/work";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/app/toast";
import { Select } from "@/components/ui/Select";
import { deskQueues, deskQueueSwitch, deskTickets } from "@/server/desk.functions";
import type { Queue } from "@/server/desk/queues";
import type { ReadProject } from "@/server/projects/projects";
import { Labeled } from "../parts";
import { Alert } from "../setup/Bits";
import { NewTicket } from "./NewTicket";
import { QueueDialog } from "./QueueDialog";
import { SlaDialog } from "./SlaDialog";

type Desk = Extract<Awaited<ReturnType<typeof deskQueues>>, { ok: true }>;
type Listed = Extract<Awaited<ReturnType<typeof deskTickets>>, { ok: true }>;

const portalOf = (queue: Queue) => `${window.location.origin}/desk/${queue.slug}`;

/** The service desk of a project: what people ask for, and through where it comes in. */
export function DeskTab({
  project,
  onOpen,
}: {
  project: ReadProject;
  onOpen: (ref: string) => void;
}) {
  const [desk, setDesk] = useState<Desk | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Queue | "new" | null>(null);
  const [timing, setTiming] = useState<Queue | null>(null);
  const [opening, setOpening] = useState(false);
  const [stamp, setStamp] = useState(0);
  const load = useCallback(async () => {
    const answer = await deskQueues({ data: { projectId: project.id } }).catch(() => null);
    if (answer?.ok) setDesk(answer);
    setError(answer?.ok ? "" : failed(answer).error);
    setStamp((one) => one + 1);
  }, [project.id]);
  useEffect(() => void load(), [load]);
  useWorkNews(
    (event) => event.projectId === project.id,
    () => void load(),
  );
  const { busy, send } = useSender(load);
  if (!desk)
    return (
      <p role={error ? "alert" : "status"} className="text-sm text-muted">
        {error ? t(error) : t("Cargando…")}
      </p>
    );
  const manages = desk.may.manage && !project.archived;
  const on = desk.queues.filter((queue) => queue.state === "on");
  return (
    <div data-ui="desk" className="grid grid-cols-1 gap-4">
      <section data-ui="desk-queues" className={SECTION}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="flex-1 text-base font-semibold">{t("Colas")}</h2>
          {manages ? (
            <button type="button" onClick={() => setEditing("new")} className={PLAIN}>
              <Plus className="size-4" />
              {t("Nueva cola")}
            </button>
          ) : null}
        </div>
        <p className="max-w-prose text-sm text-muted">
          {t(
            "Por una cola entran las solicitudes de personas sin cuenta: por correo, por su portal o porque alguien del proyecto las apunta. Cada una es un paquete.",
          )}
        </p>
        <Alert text={error} />
        <ul className="divide-y divide-line">
          {desk.queues.map((queue) => (
            <li key={queue.id} data-queue={queue.name} className="grid gap-2 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
                  <p className="font-medium">{queue.name}</p>
                  <p className="text-xs text-muted">
                    {[
                      queue.state === "off" ? t("Apagada") : "",
                      queue.address,
                      t("Abiertos: {0}", { 0: queue.open }),
                      queue.unanswered ? t("Sin responder: {0}", { 0: queue.unanswered }) : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                {queue.portal && queue.state === "on" ? (
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(portalOf(queue)).then((done) =>
                        toast(done ? t("Enlace copiado") : portalOf(queue)),
                      )
                    }
                    className={QUIET}
                  >
                    {t("Copiar el enlace del portal")}
                  </button>
                ) : null}
                {manages ? (
                  <>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        void send(queue.id, () =>
                          deskQueueSwitch({
                            data: { id: queue.id, state: queue.state === "on" ? "off" : "on" },
                          }),
                        )
                      }
                      className={QUIET}
                    >
                      {queue.state === "on" ? t("Apagar") : t("Encender")}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => setTiming(queue)}
                      className={QUIET}
                    >
                      {t("Plazos")}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => setEditing(queue)}
                      className={QUIET}
                    >
                      {t("Editar")}
                    </button>
                  </>
                ) : null}
              </div>
              {queue.problem ? (
                <p role="status" className="flex items-start gap-2 text-danger">
                  <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  {t(queue.problem)}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
      {desk.queues.length ? (
        <Tickets
          projectId={project.id}
          queues={desk.queues}
          stamp={stamp}
          onOpen={onOpen}
          {...(desk.may.work && on.length && !project.archived
            ? { onNew: () => setOpening(true) }
            : {})}
        />
      ) : null}
      {editing ? (
        <QueueDialog
          projectId={project.id}
          queue={editing === "new" ? null : editing}
          desk={desk}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}
      {timing ? (
        <SlaDialog
          queue={timing}
          desk={desk}
          onClose={() => setTiming(null)}
          onDone={() => {
            setTiming(null);
            void load();
          }}
        />
      ) : null}
      {opening ? <NewTicket queues={on} onClose={() => setOpening(false)} onMade={onOpen} /> : null}
    </div>
  );
}

function Tickets({
  projectId,
  queues,
  stamp,
  onOpen,
  onNew,
}: {
  projectId: string;
  queues: Queue[];
  stamp: number;
  onOpen: (ref: string) => void;
  onNew?: () => void;
}) {
  const [queueId, setQueueId] = useState("");
  const [closed, setClosed] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Listed | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const wait = setTimeout(
      () =>
        void deskTickets({ data: { projectId, queueId: queueId || null, closed, query } })
          .catch(() => null)
          .then((answer) => {
            if (!live) return;
            if (answer?.ok) setFound(answer);
            setError(answer?.ok ? "" : failed(answer).error);
          }),
      query ? 250 : 0,
    );
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [projectId, queueId, closed, query, stamp]);
  return (
    <section className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto text-base font-semibold">{t("Tickets")}</h2>
        <div role="group" aria-label={t("Tickets")} className="flex gap-1">
          {[false, true].map((one) => (
            <button
              key={String(one)}
              type="button"
              aria-pressed={closed === one}
              onClick={() => setClosed(one)}
              className={`${QUIET} ${closed === one ? "bg-elevated text-fg" : ""}`}
            >
              {one ? t("Cerrados") : t("Abiertos")}
            </button>
          ))}
        </div>
        {onNew ? (
          <button type="button" onClick={onNew} className={PRIMARY}>
            <Plus className="size-4" />
            {t("Nuevo ticket")}
          </button>
        ) : null}
      </div>
      <div className="grid gap-3 @lg:grid-cols-2">
        <Labeled label={t("Buscar")}>
          <input
            type="search"
            value={query}
            maxLength={200}
            onChange={(event) => setQuery(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        {queues.length > 1 ? (
          <Labeled label={t("Cola")}>
            <Select value={queueId} onChange={setQueueId}>
              <option value="">{t("Todas")}</option>
              {queues.map((queue) => (
                <option key={queue.id} value={queue.id}>
                  {queue.name}
                </option>
              ))}
            </Select>
          </Labeled>
        ) : null}
      </div>
      <Alert text={error} />
      {found?.tickets.length ? (
        <ul
          data-ui="desk-tickets"
          className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface"
        >
          {found.tickets.map((ticket) => (
            <li key={ticket.id}>
              <button
                type="button"
                onClick={() => onOpen(ticket.ref)}
                className="flex min-h-14 w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-left text-sm hover:bg-elevated"
              >
                <span className="min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]">
                  <span className="mr-2 font-mono text-xs text-muted">{ticket.ref}</span>
                  {ticket.title}
                  <span className="block text-xs text-muted">
                    {[
                      ticket.requester || t("Datos borrados"),
                      showTime(ticket.openedAt),
                      ticket.assignee || t("Sin asignar"),
                    ].join(" · ")}
                  </span>
                </span>
                {ticket.late || ticket.dueAt ? (
                  <span className={ticket.late ? "text-danger" : "text-muted"}>
                    {ticket.late
                      ? t("Fuera de plazo")
                      : t("Plazo: {0}", { 0: showTime(ticket.dueAt!) })}
                  </span>
                ) : null}
                <span className="text-muted">{t(ticket.state)}</span>
                {!ticket.closed && !ticket.answered ? (
                  <span className="rounded-full bg-elevated px-2 py-0.5 text-xs">
                    {t("Sin responder")}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : found ? (
        <p className="text-sm text-muted">{t("Ninguno.")}</p>
      ) : null}
      {found?.more ? (
        <p className="text-sm text-muted">
          {t("Hay más: busca o elige una cola para encontrarlos.")}
        </p>
      ) : null}
    </section>
  );
}
