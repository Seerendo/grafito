import { ListTree, Pencil, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, DOT, FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import {
  asColor,
  ICONS,
  PLANNING,
  QUIET,
  SECTION,
  useSender,
  type Color,
  type Setup,
  type SetupType,
} from "@/app/projects/setup";
import { failed, iconOf, type Failure } from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { workTypeSave } from "@/server/work-setup.functions";
import { Labeled } from "../parts";
import { Actions, Alert, Check, ColorPick } from "./Bits";
import { FormEditor } from "./FormEditor";

type Draft = Omit<SetupType, "id" | "color"> & { id?: string; color: Color; everywhere: boolean };

const draftOf = (type: SetupType): Draft => ({
  ...type,
  color: asColor(type.color),
  everywhere: false,
});

/** The types of package: how each one is planned, looks and moves. */
export function Types({ setup, reload }: { setup: Setup; reload: () => Promise<unknown> }) {
  const { busy, send } = useSender(reload);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [form, setForm] = useState<SetupType | null>(null);
  const published = setup.flows.filter((flow) => flow.number !== null && !flow.archived);
  const flowName = (id: string) => setup.flows.find((flow) => flow.id === id)?.name ?? "—";
  const fresh = (): Draft => ({
    name: "",
    description: "",
    icon: "task",
    color: "slate",
    planning: "work",
    issue: false,
    template: "",
    flowId: published[0]?.id ?? "",
    archived: false,
    everywhere: false,
  });
  return (
    <section data-ui="work-types" className={SECTION}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-base font-semibold">{t("Tipos de paquetes")}</h2>
        <button
          type="button"
          disabled={!published.length}
          onClick={() => setEditing(fresh())}
          className={PLAIN}
        >
          <Plus className="size-4" />
          {t("Nuevo tipo")}
        </button>
      </div>
      {published.length ? null : (
        <p className="text-sm text-muted">{t("Publica antes un flujo para poder hacer tipos.")}</p>
      )}
      <ul className="divide-y divide-line">
        {setup.types.map((type) => {
          const Icon = iconOf(type.icon);
          return (
            <li
              key={type.id}
              data-type={type.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
            >
              <span
                aria-hidden="true"
                className={`grid size-8 shrink-0 place-items-center rounded-md text-white ${DOT[type.color] ?? DOT.slate}`}
              >
                <Icon className="size-4" />
              </span>
              <div className="min-w-0 flex-1 basis-40">
                <p className={`truncate ${type.archived ? "text-muted" : "text-fg"}`}>
                  {t(type.name)}
                  {type.archived ? <span className="ml-2 text-xs">{t("Archivado")}</span> : null}
                </p>
                <p className="text-xs text-muted">
                  {t(PLANNING[type.planning])} · {flowName(type.flowId)}
                  {type.issue ? ` · ${t("Sale en el tracker")}` : ""}
                </p>
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setForm(type)}
                aria-label={t("Formulario de {0}", { 0: t(type.name) })}
                className={QUIET}
              >
                <ListTree className="size-4" />
                <span className="hidden @xl:inline">{t("Formulario")}</span>
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setEditing(draftOf(type))}
                aria-label={t("Editar {0}", { 0: t(type.name) })}
                className={QUIET}
              >
                <Pencil className="size-4" />
                <span className="hidden @xl:inline">{t("Editar")}</span>
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void send(type.id, () =>
                    workTypeSave({ data: { ...draftOf(type), archived: !type.archived } }),
                  )
                }
                className={QUIET}
              >
                {busy === type.id
                  ? t("Guardando…")
                  : type.archived
                    ? t("Recuperar")
                    : t("Archivar")}
              </button>
            </li>
          );
        })}
      </ul>
      {editing ? (
        <TypeDialog
          draft={editing}
          setup={setup}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await reload();
          }}
        />
      ) : null}
      {form ? (
        <FormEditor
          setup={setup}
          type={form}
          projectId={null}
          onClose={() => setForm(null)}
          onSaved={reload}
        />
      ) : null}
    </section>
  );
}

function TypeDialog({
  draft,
  setup,
  onClose,
  onSaved,
}: {
  draft: Draft;
  setup: Setup;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [next, setNext] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setNext((before) => ({ ...before, [key]: value }));
  // Only published flows; the one it has stays offered although it was put away.
  const flows = setup.flows.filter(
    (flow) => flow.number !== null && (!flow.archived || flow.id === draft.flowId),
  );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !next.name.trim() || !next.flowId) return;
    setBusy(true);
    const answer = await workTypeSave({ data: next }).catch(() => null);
    setBusy(false);
    if (answer?.ok) await onSaved();
    else setFailure(failed(answer));
  };
  return (
    <Modal
      title={draft.id ? t("Editar tipo") : t("Nuevo tipo")}
      onClose={onClose}
      keepOpen
      dirty={JSON.stringify(next) !== JSON.stringify(draft)}
    >
      <form onSubmit={(event) => void submit(event)} className="grid gap-3">
        <Labeled label={t("Nombre")}>
          <input
            value={next.name}
            maxLength={60}
            autoFocus
            onChange={(event) => set("name", event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Descripción")}>
          <textarea
            value={next.description}
            maxLength={500}
            onChange={(event) => set("description", event.target.value)}
            className={AREA}
          />
        </Labeled>
        <fieldset className="grid gap-1 text-sm">
          <legend className="mb-1 text-muted">{t("Icono")}</legend>
          <div className="flex flex-wrap gap-1">
            {Object.entries(ICONS).map(([icon, label]) => {
              const Icon = iconOf(icon);
              return (
                <label
                  key={icon}
                  title={t(label)}
                  className={`grid size-11 cursor-pointer place-items-center rounded-md border has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent ${
                    next.icon === icon ? "border-fg" : "border-transparent"
                  }`}
                >
                  <input
                    type="radio"
                    name="icon"
                    value={icon}
                    checked={next.icon === icon}
                    onChange={() => set("icon", icon)}
                    aria-label={t(label)}
                    className="sr-only"
                  />
                  <Icon aria-hidden="true" className="size-5" />
                </label>
              );
            })}
          </div>
        </fieldset>
        <ColorPick value={next.color} onChange={(color) => set("color", color)} />
        <Labeled label={t("Cómo se planifica")}>
          <Select
            value={next.planning}
            onChange={(value) => set("planning", value as Draft["planning"])}
          >
            {Object.entries(PLANNING).map(([planning, label]) => (
              <option key={planning} value={planning}>
                {t(label)}
              </option>
            ))}
          </Select>
        </Labeled>
        <Check
          label={t("Sale en el tracker")}
          checked={next.issue}
          onChange={(on) => set("issue", on)}
        />
        <Labeled label={t("Flujo")}>
          <Select value={next.flowId} onChange={(value) => set("flowId", value)}>
            {flows.map((flow) => (
              <option key={flow.id} value={flow.id}>
                {flow.name}
              </option>
            ))}
          </Select>
        </Labeled>
        <Labeled label={t("Plantilla de la descripción (Markdown)")}>
          <textarea
            value={next.template}
            maxLength={20_000}
            onChange={(event) => set("template", event.target.value)}
            className={`${AREA} font-mono`}
          />
        </Labeled>
        {draft.id ? null : (
          <Check
            label={t("Añadirlo a todos los proyectos")}
            checked={next.everywhere}
            onChange={(on) => set("everywhere", on)}
          />
        )}
        <Alert text={failure?.error ?? ""} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button
            type="submit"
            disabled={busy || !next.name.trim() || !next.flowId}
            className={PRIMARY}
          >
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}
