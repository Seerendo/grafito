import { Pencil, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import {
  QUIET,
  SECTION,
  simpleFlow,
  useSender,
  type Setup,
  type SetupFlow,
} from "@/app/projects/setup";
import { failed, type Failure } from "@/app/projects/work";
import { Sure } from "@/components/chat/Sure";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { flowSave } from "@/server/work-setup.functions";
import { Labeled } from "../parts";
import { Actions, Alert } from "./Bits";
import { FlowEditor } from "./FlowEditor";
import { FlowMoves } from "./FlowMoves";

type Status = {
  id: string;
  name: string;
  color: string;
  category: string | null;
  archived: boolean;
};
type Role = { id: string; name: string; archived: boolean };

const usesText = (number: number, projects: number) =>
  projects === 1
    ? t("Versión {0}: en 1 proyecto", { 0: number })
    : t("Versión {0}: en {1} proyectos", { 0: number, 1: projects });

/** The workflows: what each one has published, its draft and where it is used. */
export function Flows({
  setup,
  reload,
  statuses,
  roles,
}: {
  setup: Setup;
  reload: () => Promise<Setup | null>;
  statuses: Status[];
  roles: Role[];
}) {
  const { busy, send } = useSender(reload);
  const [editing, setEditing] = useState<SetupFlow | null>(null);
  const [making, setMaking] = useState(false);
  const [archiving, setArchiving] = useState<SetupFlow | null>(null);
  const typesOf = (flow: SetupFlow) =>
    setup.types.filter((type) => type.flowId === flow.id).map((type) => t(type.name));
  const archive = (flow: SetupFlow) =>
    send(flow.id, () =>
      flowSave({
        data: {
          id: flow.id,
          name: flow.name,
          definition: null,
          stamp: null,
          archived: !flow.archived,
        },
      }),
    );
  const statusName = (id: string) => t(statuses.find((one) => one.id === id)?.name ?? id);
  return (
    <div className="grid min-w-0 gap-4">
      <section data-ui="work-flows" className={SECTION}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="flex-1 text-base font-semibold">{t("Flujos de trabajo")}</h2>
          <button type="button" onClick={() => setMaking(true)} className={PLAIN}>
            <Plus className="size-4" />
            {t("Nuevo flujo")}
          </button>
        </div>
        <p className="text-sm text-muted">
          {t("Por qué estados pasa cada tipo de paquete y quién lo mueve.")}
        </p>
        {setup.flows.length === 0 ? (
          <p className="text-sm text-muted">{t("Todavía no hay ninguno.")}</p>
        ) : (
          <ul className="divide-y divide-line">
            {setup.flows.map((flow) => (
              <li
                key={flow.id}
                data-flow={flow.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
              >
                <div className="min-w-0 flex-1 basis-48">
                  <p className={`truncate ${flow.archived ? "text-muted" : "text-fg"}`}>
                    {flow.name}
                    {flow.archived ? <span className="ml-2 text-xs">{t("Archivado")}</span> : null}
                  </p>
                  <p className="text-xs text-muted">
                    {flow.number === null
                      ? t("Sin publicar")
                      : t("Publicada la versión {0}", { 0: flow.number })}
                    {flow.draft ? ` · ${t("Con borrador")}` : ""}
                  </p>
                  <p className="text-xs text-muted">
                    {typesOf(flow).length
                      ? t("Lo usan: {0}", { 0: typesOf(flow).join(", ") })
                      : t("Ningún tipo lo usa.")}
                  </p>
                  {flow.uses.length ? (
                    <ul className="text-xs text-muted">
                      {flow.uses.map((use) => (
                        <li key={use.number}>{usesText(use.number, use.projects)}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
                <button
                  type="button"
                  disabled={busy !== null || flow.archived}
                  onClick={() => setEditing(flow)}
                  aria-label={t("Editar {0}", { 0: flow.name })}
                  className={QUIET}
                >
                  <Pencil className="size-4" />
                  <span className="hidden @xl:inline">{t("Editar")}</span>
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    flow.archived || !(typesOf(flow).length || flow.uses.length)
                      ? void archive(flow)
                      : setArchiving(flow)
                  }
                  className={QUIET}
                >
                  {busy === flow.id
                    ? t("Guardando…")
                    : flow.archived
                      ? t("Recuperar")
                      : t("Archivar")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {/* A version published here is read again there. */}
      <FlowMoves
        key={setup.flows.map((flow) => `${flow.id}:${flow.number}`).join()}
        statusName={statusName}
      />
      {archiving ? (
        <Sure
          title={t("¿Archivar «{0}»?", { 0: archiving.name })}
          text={t("Lo usan los tipos {0}, en {1} proyectos.", {
            0: typesOf(archiving).join(", ") || "—",
            1: archiving.uses.reduce((all, use) => all + use.projects, 0),
          })}
          action={t("Archivar")}
          onClose={() => setArchiving(null)}
          onYes={async () => {
            await archive(archiving);
            setArchiving(null);
          }}
        />
      ) : null}
      {making ? (
        <NewFlow
          setup={setup}
          statuses={statuses}
          onClose={() => setMaking(false)}
          onMade={async (id) => {
            setMaking(false);
            const fresh = await reload();
            const made = fresh?.flows.find((flow) => flow.id === id);
            if (made) setEditing(made);
          }}
        />
      ) : null}
      {editing ? (
        <FlowEditor
          start={editing}
          statuses={statuses}
          roles={roles}
          fields={setup.fields}
          reload={reload}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

function NewFlow({
  setup,
  statuses,
  onClose,
  onMade,
}: {
  setup: Setup;
  statuses: Status[];
  onClose: () => void;
  onMade: (id: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [from, setFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const copies = setup.flows.filter((flow) => flow.published ?? flow.draft);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !name.trim()) return;
    const source = copies.find((flow) => flow.id === from);
    const definition = source ? (source.published ?? source.draft) : simpleFlow(statuses);
    setBusy(true);
    const answer = await flowSave({ data: { name, definition, stamp: null } }).catch(() => null);
    setBusy(false);
    if (answer?.ok) await onMade(answer.id);
    else setFailure(failed(answer));
  };
  return (
    <Modal title={t("Nuevo flujo")} onClose={onClose} keepOpen>
      <form onSubmit={(event) => void submit(event)} className="grid gap-3">
        <Labeled label={t("Nombre")}>
          <input
            value={name}
            maxLength={60}
            autoFocus
            onChange={(event) => setName(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Parte de")}>
          <Select value={from} onChange={setFrom}>
            <option value="">{t("Uno simple: empezar, terminar y reabrir")}</option>
            {copies.map((flow) => (
              <option key={flow.id} value={flow.id}>
                {t("Una copia de {0}", { 0: flow.name })}
              </option>
            ))}
          </Select>
        </Labeled>
        <Alert text={failure?.error ?? ""} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !name.trim()} className={PRIMARY}>
            {busy ? t("Guardando…") : t("Crear")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}
