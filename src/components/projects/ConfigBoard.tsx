import { Pencil, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { DOT, LEVELS } from "@/app/projects/look";
import { toast } from "@/app/toast";
import { useWindowRefresh } from "@/app/window-context";
import { Sure } from "@/components/chat/Sure";
import { Modal } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import {
  projectChoices,
  projectChoiceSave,
  projectOrgsSave,
  projectRoleSave,
} from "@/server/projects.functions";

type Catalog = Extract<Awaited<ReturnType<typeof projectChoices>>, { ok: true }>;
type Role = Catalog["roles"][number];
type Choice = Catalog["choices"][number];
type Kind = Choice["kind"];
type Org = Catalog["orgs"][number];

const COLORS = ["slate", "blue", "green", "amber", "red", "violet"] as const;
const CATEGORIES = ["open", "active", "done", "cancelled"] as const;

const FIELD = "h-11 w-full min-w-0 rounded-md border border-line bg-inset px-3 text-sm text-fg";
const PRIMARY =
  "inline-flex h-11 items-center justify-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50";
const PLAIN =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-line px-3 text-sm text-fg hover:bg-elevated disabled:opacity-50";
const QUIET =
  "inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm text-muted hover:text-fg disabled:opacity-50";
const SECTION = "grid gap-3 rounded-lg border border-line bg-surface p-4";

const FAILED = { ok: false as const, error: "No se pudo completar." };
type Answer = { ok: true } | { ok: false; error: string };

const levelName = (level: number) => t(LEVELS[level] ?? "");

function categoryName(category: string | null): string {
  if (category === "active") return t("En marcha");
  if (category === "done") return t("Terminado");
  if (category === "cancelled") return t("Cancelado");
  return t("Por empezar o en espera");
}

function colorName(color: string): string {
  if (color === "blue") return t("Azul");
  if (color === "green") return t("Verde");
  if (color === "amber") return t("Ámbar");
  if (color === "red") return t("Rojo");
  if (color === "violet") return t("Violeta");
  return t("Gris");
}

const inProjects = (n: number) => (n === 1 ? t("En 1 proyecto") : t("En {0} proyectos", { 0: n }));

/** One save at a time; the answer is told, and the catalogue read again when it went well. */
function useSender(reload: () => Promise<void>) {
  const [busy, setBusy] = useState<string | null>(null);
  const sending = useRef(false);
  const send = useCallback(
    async (what: string, call: () => Promise<Answer>): Promise<boolean> => {
      if (sending.current) return false;
      sending.current = true;
      setBusy(what);
      const answer = await call().catch(() => FAILED);
      if (answer.ok) await reload();
      else toast(t(answer.error), "danger");
      sending.current = false;
      setBusy(null);
      return answer.ok;
    },
    [reload],
  );
  return { busy, send };
}

/** What is common to every project: roles, lists and the organizations that have them. */
export function ConfigBoard() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const answer = await projectChoices({ data: {} }).catch(() => FAILED);
    if (answer.ok) setCatalog(answer);
    setError(answer.ok ? "" : answer.error);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useWindowRefresh(() => void load());

  if (!catalog)
    return error ? (
      <p className="text-sm text-danger">{t(error)}</p>
    ) : (
      <p className="text-sm text-muted">{t("Cargando…")}</p>
    );
  return (
    <div data-ui="project-config" className="grid max-w-3xl gap-4">
      <Roles roles={catalog.roles} reload={load} />
      <Choices kind="project_state" choices={catalog.choices} reload={load} />
      <Choices kind="priority" choices={catalog.choices} reload={load} />
      <Orgs
        key={catalog.orgIds.join("\n")}
        orgIds={catalog.orgIds}
        orgs={catalog.orgs}
        reload={load}
      />
    </div>
  );
}

// ── Roles ────────────────────────────────────────────────────────────────────

type RoleDraft = { id?: string; name: string; level: number; archived: boolean };

function Roles({ roles, reload }: { roles: Role[]; reload: () => Promise<void> }) {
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
        {t("Lo que puede hacer en un proyecto cada persona que está en él.")}
      </p>
      <ul className="divide-y divide-line">
        {roles.map((role) => (
          <li key={role.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
            <div className="min-w-0 flex-1 basis-40">
              <p className={`truncate ${role.archived ? "text-faint" : "text-fg"}`}>
                {role.name}
                {role.archived ? <span className="ml-2 text-xs">{t("Archivado")}</span> : null}
              </p>
              <p className="text-xs text-faint">
                {levelName(role.level)} · {inProjects(role.projects)}
              </p>
            </div>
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

type ChoiceDraft = {
  id?: string;
  kind: Kind;
  name: string;
  color: (typeof COLORS)[number];
  category: (typeof CATEGORIES)[number] | null;
  archived: boolean;
};

const asColor = (color: string) => COLORS.find((one) => one === color) ?? "slate";
const asCategory = (category: string | null) =>
  CATEGORIES.find((one) => one === category) ?? "open";

function draftOf(choice: Choice): ChoiceDraft {
  return {
    id: choice.id,
    kind: choice.kind,
    name: choice.name,
    color: asColor(choice.color),
    category: choice.kind === "project_state" ? asCategory(choice.category) : null,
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
  const states = kind === "project_state";
  const mine = choices.filter((choice) => choice.kind === kind);
  const save = (draft: ChoiceDraft, what: string) =>
    send(what, () => projectChoiceSave({ data: draft }));
  return (
    <section className={SECTION}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-base font-semibold">
          {states ? t("Estados de los proyectos") : t("Prioridades")}
        </h2>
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
          {states ? t("Nuevo estado") : t("Nueva prioridad")}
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
                <p className={`truncate ${choice.archived ? "text-faint" : "text-fg"}`}>
                  {choice.name}
                  {choice.archived ? <span className="ml-2 text-xs">{t("Archivado")}</span> : null}
                </p>
                {states ? (
                  <p className="text-xs text-faint">{categoryName(choice.category)}</p>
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
  const states = draft.kind === "project_state";
  const title = states
    ? draft.id
      ? t("Editar estado")
      : t("Nuevo estado")
    : draft.id
      ? t("Editar prioridad")
      : t("Nueva prioridad");
  return (
    <Modal title={title} onClose={onClose} keepOpen>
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
        {states ? (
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
        <fieldset className="grid gap-1 text-sm">
          <legend className="mb-1 text-muted">{t("Color")}</legend>
          <div className="flex flex-wrap gap-1">
            {COLORS.map((color) => (
              <label
                key={color}
                title={colorName(color)}
                className={`grid size-10 cursor-pointer place-items-center rounded-md border has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent ${
                  next.color === color ? "border-fg" : "border-transparent"
                }`}
              >
                <input
                  type="radio"
                  name="color"
                  value={color}
                  checked={next.color === color}
                  onChange={() => setNext({ ...next, color })}
                  aria-label={colorName(color)}
                  className="sr-only"
                />
                <span aria-hidden="true" className={`size-5 rounded-full ${DOT[color]}`} />
              </label>
            ))}
          </div>
        </fieldset>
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
  orgs,
  reload,
}: {
  orgIds: string[];
  orgs: Org[];
  reload: () => Promise<void>;
}) {
  const { busy, send } = useSender(reload);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(orgIds));
  const [query, setQuery] = useState("");
  const known = useMemo(() => new Set(orgs.map((org) => org.id)), [orgs]);
  // Those chosen that this person cannot see now stay chosen when saving.
  const unseen = orgIds.filter((id) => !known.has(id)).length;
  const changed = chosen.size !== orgIds.length || orgIds.some((id) => !chosen.has(id));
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
          ? t("Ninguna elegida: todas pueden tener proyectos.")
          : chosen.size === 1
            ? t("Solo 1 organización, y las que tiene debajo, puede tener proyectos.")
            : t("Solo {0} organizaciones, y las que tienen debajo, pueden tener proyectos.", {
                0: chosen.size,
              })}
      </p>
      {unseen ? (
        <p className="text-xs text-faint">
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
            <label className="flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2 text-sm hover:bg-elevated">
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
