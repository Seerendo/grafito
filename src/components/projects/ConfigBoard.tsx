import { Pencil, Plus, ShieldCheck } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type FormEvent,
} from "react";
import { t } from "@/app/i18n";
import { isConfigPart } from "@/app/projects/config-parts";
import { DOT, FIELD, LEVELS, PLAIN, PRIMARY } from "@/app/projects/look";
import { withPaths } from "@/domain/orgs";
import {
  asColor,
  CATEGORIES,
  categoryName,
  QUIET,
  SECTION,
  useSender,
  useSetup,
  type Color,
} from "@/app/projects/setup";
import { toast } from "@/app/toast";
import { useWindowRefresh } from "@/app/window-context";
import { Sure } from "@/components/ui/Sure";
import { Modal } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import {
  projectChoices,
  projectChoiceSave,
  projectOrgsSave,
  projectRoleRightsSave,
  projectRoleSave,
} from "@/server/projects.functions";
import { ColorPick } from "./setup/Bits";
import { WorkCalendarEditor } from "./setup/Calendar";
import { Fields } from "./setup/Fields";
import { Flows } from "./setup/Flows";
import { Hooks } from "./setup/Hooks";
import { RoleRights } from "./setup/RoleRights";
import { Types } from "./setup/Types";

type Catalog = Extract<Awaited<ReturnType<typeof projectChoices>>, { ok: true }>;
type Role = Catalog["roles"][number];
type Choice = Catalog["choices"][number];
type Kind = Choice["kind"];
type Org = Catalog["orgs"][number];

const FAILED = { ok: false as const, error: "No se pudo completar." };

const levelName = (level: number) => t(LEVELS[level] ?? "");

const inProjects = (n: number) => (n === 1 ? t("En 1 proyecto") : t("En {0} proyectos", { 0: n }));

/** What is common to every project, a part at a time, in Administración. */
export function ConfigBoard({ part: asked }: { part?: string }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState("");
  const { setup, error: setupError, load: loadSetup } = useSetup(null);
  const part = isConfigPart(asked) ? asked : "papeles";
  const load = useCallback(async () => {
    const answer = await projectChoices({ data: {} }).catch(() => FAILED);
    if (answer.ok) setCatalog(answer);
    setError(answer.ok ? "" : answer.error);
  }, []);
  // A state of the packages is in the lists and in the flows: both are read again.
  const loadAll = useCallback(async () => {
    await Promise.all([load(), loadSetup()]);
  }, [load, loadSetup]);
  useEffect(() => {
    void load();
  }, [load]);
  useWindowRefresh(() => void loadAll());

  if (!catalog)
    return error ? (
      <p className="text-sm text-danger">{t(error)}</p>
    ) : (
      <p className="text-sm text-muted">{t("Cargando…")}</p>
    );
  const lists = (kind: Kind) => <Choices kind={kind} choices={catalog.choices} reload={loadAll} />;
  const waiting = setup ? null : setupError ? (
    <p className="text-sm text-danger">{t(setupError)}</p>
  ) : (
    <p className="text-sm text-muted">{t("Cargando…")}</p>
  );
  return (
    <div data-ui="project-config" data-part={part} className="@container grid grid-cols-1 gap-4">
      {part === "papeles" ? (
        <Roles
          roles={catalog.roles}
          rights={catalog.rights}
          types={setup?.types ?? []}
          reload={load}
        />
      ) : part === "listas" ? (
        <div className="grid items-start gap-4 @4xl:grid-cols-2">
          {lists("priority")}
          {lists("severity")}
          {lists("resolution")}
          {lists("project_state")}
        </div>
      ) : part === "organizaciones" ? (
        <Orgs
          key={`${catalog.someOrgs}\n${catalog.orgIds.join("\n")}`}
          orgIds={catalog.orgIds}
          some={catalog.someOrgs}
          orgs={catalog.orgs}
          reload={load}
        />
      ) : part === "calendario" ? (
        <WorkCalendars orgs={catalog.orgs} />
      ) : part === "webhooks" ? (
        <Hooks />
      ) : part === "tipos" ? (
        (waiting ?? <Types setup={setup!} reload={loadSetup} />)
      ) : part === "campos" ? (
        (waiting ?? <Fields setup={setup!} reload={loadSetup} />)
      ) : (
        (waiting ?? (
          <div className="grid items-start gap-4 @5xl:grid-cols-2">
            <Flows
              setup={setup!}
              reload={loadSetup}
              statuses={catalog.choices.filter((choice) => choice.kind === "status")}
              roles={catalog.roles}
            />
            {lists("status")}
          </div>
        ))
      )}
    </div>
  );
}

// ── Roles ────────────────────────────────────────────────────────────────────

type RoleDraft = { id?: string; name: string; level: number; archived: boolean };

function Roles({
  roles,
  rights,
  types,
  reload,
}: {
  roles: Role[];
  rights: Catalog["rights"];
  types: ComponentProps<typeof RoleRights>["types"];
  reload: () => Promise<void>;
}) {
  const [byType, setByType] = useState<Role | null>(null);
  const { busy, send } = useSender(reload);
  const [editing, setEditing] = useState<RoleDraft | null>(null);
  const save = (draft: RoleDraft, what: string) =>
    send(what, () => projectRoleSave({ data: draft }));
  return (
    <section className={SECTION}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-base font-semibold">{t("Papeles en los proyectos")}</h2>
        <button
          type="button"
          onClick={() => setEditing({ name: "", level: 2, archived: false })}
          className={PLAIN}
        >
          <Plus className="size-4" />
          {t("Nuevo papel")}
        </button>
      </div>
      <p className="text-sm text-muted">
        {t(
          "Lo que puede hacer en un proyecto cada persona que está en él. A cada persona se le da un papel en Participantes, dentro del proyecto; para darle otros permisos, crea un papel y di qué puede con cada tipo de paquete.",
        )}
      </p>
      <ul className="divide-y divide-line">
        {roles.map((role) => (
          <li key={role.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
            <div className="min-w-0 flex-1 basis-40">
              <p className={`truncate ${role.archived ? "text-muted" : "text-fg"}`}>
                {role.name}
                {role.archived ? <span className="ml-2 text-xs">{t("Archivado")}</span> : null}
              </p>
              <p className="text-xs text-muted">
                {levelName(role.level)} · {inProjects(role.projects)}
                {role.level < 3 && rights.some((one) => one.roleId === role.id)
                  ? ` · ${t("Con permisos por tipo")}`
                  : ""}
              </p>
            </div>
            {role.level < 3 && types.length ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setByType(role)}
                aria-label={t("Permisos de {0} por tipo", { 0: role.name })}
                className={QUIET}
              >
                <ShieldCheck className="size-4" />
                <span className="hidden @xl:inline">{t("Permisos por tipo")}</span>
              </button>
            ) : null}
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setEditing({ ...role })}
              aria-label={t("Editar {0}", { 0: role.name })}
              className={QUIET}
            >
              <Pencil className="size-4" />
              <span className="hidden @xl:inline">{t("Editar")}</span>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void save({ ...role, archived: !role.archived }, role.id)}
              className={QUIET}
            >
              {busy === role.id ? t("Guardando…") : role.archived ? t("Recuperar") : t("Archivar")}
            </button>
          </li>
        ))}
      </ul>
      {byType ? (
        <RoleRights
          role={byType}
          types={types}
          rights={rights}
          busy={busy === "rights"}
          onClose={() => setByType(null)}
          onSave={async (lines) => {
            const saved = await send("rights", () =>
              projectRoleRightsSave({ data: { roleId: byType.id, rights: lines } }),
            );
            if (saved) setByType(null);
          }}
        />
      ) : null}
      {editing ? (
        <RoleDialog
          draft={editing}
          before={roles.find((role) => role.id === editing.id) ?? null}
          onClose={() => setEditing(null)}
          onSave={async (draft) => {
            if (await save(draft, "dialog")) setEditing(null);
          }}
          busy={busy === "dialog"}
        />
      ) : null}
    </section>
  );
}

function RoleDialog({
  draft,
  before,
  busy,
  onClose,
  onSave,
}: {
  draft: RoleDraft;
  before: Role | null;
  busy: boolean;
  onClose: () => void;
  onSave: (draft: RoleDraft) => Promise<void>;
}) {
  const [name, setName] = useState(draft.name);
  const [level, setLevel] = useState(draft.level);
  const [asking, setAsking] = useState(false);
  const next = { ...draft, name, level };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !name.trim()) return;
    // The level reaches every project where somebody has this role: that is said first.
    if (before && before.projects > 0 && before.level !== level) setAsking(true);
    else void onSave(next);
  };
  return (
    <>
      <Modal title={draft.id ? t("Editar papel") : t("Nuevo papel")} onClose={onClose} keepOpen>
        <form onSubmit={submit} className="grid gap-3">
          <label className="grid gap-1 text-sm">
            <span className="text-muted">{t("Nombre")}</span>
            <input
              value={name}
              maxLength={60}
              autoFocus
              onChange={(event) => setName(event.target.value)}
              className={FIELD}
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-muted">{t("Nivel")}</span>
            <Select value={String(level)} onChange={(value) => setLevel(Number(value))}>
              <option value="1">{levelName(1)}</option>
              <option value="2">{levelName(2)}</option>
              <option value="3">{levelName(3)}</option>
            </Select>
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={QUIET}>
              {t("Cancelar")}
            </button>
            <button type="submit" disabled={busy || !name.trim()} className={PRIMARY}>
              {busy ? t("Guardando…") : t("Guardar")}
            </button>
          </div>
        </form>
      </Modal>
      {asking && before ? (
        <Sure
          title={t("¿Cambiar el nivel?")}
          text={t("Las personas con el papel {0} pasan a «{1}» en {2} proyectos.", {
            0: before.name,
            1: levelName(level),
            2: before.projects,
          })}
          action={t("Cambiar")}
          onClose={() => setAsking(false)}
          onYes={async () => {
            await onSave(next);
            setAsking(false);
          }}
        />
      ) : null}
    </>
  );
}

// ── Lists ────────────────────────────────────────────────────────────────────

/** The words of each list; those with a category are states. */
const WORDS: Record<Kind, { title: string; add: string; edit: string }> = {
  project_state: {
    title: "Estados de los proyectos",
    add: "Nuevo estado",
    edit: "Editar estado",
  },
  status: { title: "Estados de los paquetes", add: "Nuevo estado", edit: "Editar estado" },
  priority: { title: "Prioridades", add: "Nueva prioridad", edit: "Editar prioridad" },
  severity: { title: "Gravedades", add: "Nueva gravedad", edit: "Editar gravedad" },
  resolution: { title: "Resoluciones", add: "Nueva resolución", edit: "Editar resolución" },
};
const grouped = (kind: Kind) => kind === "project_state" || kind === "status";

type ChoiceDraft = {
  id?: string;
  kind: Kind;
  name: string;
  color: Color;
  category: (typeof CATEGORIES)[number] | null;
  archived: boolean;
};

const asCategory = (category: string | null) =>
  CATEGORIES.find((one) => one === category) ?? "open";

function draftOf(choice: Choice): ChoiceDraft {
  return {
    id: choice.id,
    kind: choice.kind,
    name: choice.name,
    color: asColor(choice.color),
    category: grouped(choice.kind) ? asCategory(choice.category) : null,
    archived: choice.archived,
  };
}

function Choices({
  kind,
  choices,
  reload,
}: {
  kind: Kind;
  choices: Choice[];
  reload: () => Promise<void>;
}) {
  const { busy, send } = useSender(reload);
  const [editing, setEditing] = useState<ChoiceDraft | null>(null);
  const states = grouped(kind);
  const words = WORDS[kind];
  const mine = choices.filter((choice) => choice.kind === kind);
  const save = (draft: ChoiceDraft, what: string) =>
    send(what, () => projectChoiceSave({ data: draft }));
  return (
    <section className={SECTION} data-list={kind}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-base font-semibold">{t(words.title)}</h2>
        <button
          type="button"
          onClick={() =>
            setEditing({
              kind,
              name: "",
              color: "slate",
              category: states ? "open" : null,
              archived: false,
            })
          }
          className={PLAIN}
        >
          <Plus className="size-4" />
          {t(words.add)}
        </button>
      </div>
      {mine.length === 0 ? (
        <p className="text-sm text-muted">{t("Todavía no hay ninguna.")}</p>
      ) : (
        <ul className="divide-y divide-line">
          {mine.map((choice) => (
            <li
              key={choice.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
            >
              <span
                aria-hidden="true"
                className={`size-3 shrink-0 rounded-full ${DOT[choice.color] ?? DOT.slate}`}
              />
              <div className="min-w-0 flex-1 basis-32">
                <p className={`truncate ${choice.archived ? "text-muted" : "text-fg"}`}>
                  {choice.name}
                  {choice.archived ? <span className="ml-2 text-xs">{t("Archivado")}</span> : null}
                </p>
                {states ? (
                  <p className="text-xs text-muted">{categoryName(choice.category)}</p>
                ) : null}
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setEditing(draftOf(choice))}
                aria-label={t("Editar {0}", { 0: choice.name })}
                className={QUIET}
              >
                <Pencil className="size-4" />
                <span className="hidden @xl:inline">{t("Editar")}</span>
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void save({ ...draftOf(choice), archived: !choice.archived }, choice.id)
                }
                className={QUIET}
              >
                {busy === choice.id
                  ? t("Guardando…")
                  : choice.archived
                    ? t("Recuperar")
                    : t("Archivar")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <ChoiceDialog
          draft={editing}
          busy={busy === "dialog"}
          onClose={() => setEditing(null)}
          onSave={async (draft) => {
            if (await save(draft, "dialog")) setEditing(null);
          }}
        />
      ) : null}
    </section>
  );
}

function ChoiceDialog({
  draft,
  busy,
  onClose,
  onSave,
}: {
  draft: ChoiceDraft;
  busy: boolean;
  onClose: () => void;
  onSave: (draft: ChoiceDraft) => Promise<void>;
}) {
  const [next, setNext] = useState(draft);
  const words = WORDS[draft.kind];
  return (
    <Modal title={t(draft.id ? words.edit : words.add)} onClose={onClose} keepOpen>
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && next.name.trim()) void onSave(next);
        }}
      >
        <label className="grid gap-1 text-sm">
          <span className="text-muted">{t("Nombre")}</span>
          <input
            value={next.name}
            maxLength={60}
            autoFocus
            onChange={(event) => setNext({ ...next, name: event.target.value })}
            className={FIELD}
          />
        </label>
        {grouped(draft.kind) ? (
          <label className="grid gap-1 text-sm">
            <span className="text-muted">{t("Qué significa")}</span>
            <Select
              value={next.category ?? "open"}
              onChange={(value) => setNext({ ...next, category: asCategory(value) })}
            >
              {CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {categoryName(category)}
                </option>
              ))}
            </Select>
          </label>
        ) : null}
        <ColorPick value={next.color} onChange={(color) => setNext({ ...next, color })} />
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !next.name.trim()} className={PRIMARY}>
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ── Organizations ────────────────────────────────────────────────────────────

/** How many organizations are shown before a search is offered. */
const LONG = 8;

function Orgs({
  orgIds,
  some,
  orgs,
  reload,
}: {
  orgIds: string[];
  /** Those are the only ones; when they are deleted there is none, and not all. */
  some: boolean;
  orgs: Org[];
  reload: () => Promise<void>;
}) {
  const { busy, send } = useSender(reload);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(orgIds));
  const [query, setQuery] = useState("");
  const known = useMemo(() => new Set(orgs.map((org) => org.id)), [orgs]);
  // Those chosen that this person cannot see now stay chosen when saving.
  const unseen = orgIds.filter((id) => !known.has(id)).length;
  const none = some && !orgIds.length;
  const changed = none || chosen.size !== orgIds.length || orgIds.some((id) => !chosen.has(id));
  const needle = query.trim().toLowerCase();
  const shown = orgs.filter((org) => !needle || org.name.toLowerCase().includes(needle));
  const toggle = (id: string, on: boolean) =>
    setChosen((before) => {
      const after = new Set(before);
      if (on) after.add(id);
      else after.delete(id);
      return after;
    });
  return (
    <section className={SECTION}>
      <h2 className="text-base font-semibold">{t("Organizaciones con proyectos")}</h2>
      <p className="text-sm text-muted">
        {chosen.size === 0
          ? none
            ? t("La organización elegida ya no está: ninguna puede tener proyectos.")
            : t("Ninguna elegida: todas pueden tener proyectos.")
          : chosen.size === 1
            ? t("Solo 1 organización, y las que tiene debajo, puede tener proyectos.")
            : t("Solo {0} organizaciones, y las que tienen debajo, pueden tener proyectos.", {
                0: chosen.size,
              })}
      </p>
      {unseen ? (
        <p className="text-xs text-muted">
          {t("{0} de las elegidas no se ven desde aquí y siguen elegidas.", { 0: unseen })}
        </p>
      ) : null}
      {orgs.length > LONG ? (
        <div className="flex">
          <SearchField value={query} onChange={setQuery} placeholder={t("Buscar organización")} />
        </div>
      ) : null}
      <ul className="max-h-72 overflow-y-auto">
        {shown.length === 0 ? (
          <li className="px-1 py-2 text-sm text-muted">{t("Ninguna organización coincide.")}</li>
        ) : null}
        {shown.map((org) => (
          <li key={org.id}>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 text-sm hover:bg-elevated">
              <input
                type="checkbox"
                checked={chosen.has(org.id)}
                onChange={(event) => toggle(org.id, event.target.checked)}
              />
              <span className="min-w-0 flex-1 truncate">{org.name}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {chosen.size ? (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => setChosen(new Set())}
            className={QUIET}
          >
            {t("Dejar todas")}
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy !== null || !changed}
          onClick={() =>
            void send("orgs", () => projectOrgsSave({ data: { ids: [...chosen] } })).then(
              (ok) => ok && toast(t("Guardado.")),
            )
          }
          className={PRIMARY}
        >
          {busy === "orgs" ? t("Guardando…") : t("Guardar")}
        </button>
      </div>
    </section>
  );
}

// ── Working calendars ────────────────────────────────────────────────────────

/** The instance's, and the one of each organization that wants other days. */
function WorkCalendars({ orgs }: { orgs: Org[] }) {
  const [orgId, setOrgId] = useState("");
  const named = useMemo(() => withPaths(orgs).sort((a, b) => a.path.localeCompare(b.path)), [orgs]);
  return (
    <section data-ui="work-calendars" className={SECTION}>
      <h2 className="text-base font-semibold">{t("Calendario laboral")}</h2>
      <p className="text-sm text-muted">
        {t(
          "Qué días y horas se trabaja. Una organización, un proyecto o una persona pueden decir otros; lo que no dicen, lo toman de arriba.",
        )}
      </p>
      <label className="grid gap-1 text-sm">
        <span className="text-muted">{t("De quién")}</span>
        <Select value={orgId} onChange={setOrgId}>
          <option value="">{t("Toda la instalación")}</option>
          {named.map((org) => (
            <option key={org.id} value={org.id}>
              {org.path}
            </option>
          ))}
        </Select>
      </label>
      <WorkCalendarEditor
        key={orgId || "instance"}
        scope={orgId ? "org" : "instance"}
        ownerId={orgId || null}
      />
    </section>
  );
}
