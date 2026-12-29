import { Archive, Plus, UserMinus, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import type { Person } from "@/app/people";
import { toast } from "@/app/toast";
import { useWindowRefresh } from "@/app/window-context";
import { Modal } from "@/components/ui/Modal";
import { PeopleList } from "@/components/ui/PeopleList";
import { Select } from "@/components/ui/Select";
import {
  teamCreate,
  teamMemberSet,
  teamPeople,
  teamsState,
  teamUpdate,
} from "@/server/projects.functions";

type State = Extract<Awaited<ReturnType<typeof teamsState>>, { ok: true }>;
type Team = State["teams"][number];

const FIELD = "h-11 w-full min-w-0 rounded-md border border-line bg-inset px-3 text-sm text-fg";
const PRIMARY =
  "inline-flex h-11 items-center justify-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50";
const PLAIN =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-line px-3 text-sm text-fg hover:bg-elevated disabled:opacity-50";

const FAILED = { ok: false as const, error: "No se pudo completar." };

function said(answer: { ok: false; error: string }): void {
  toast(t(answer.error), "danger");
}

/** The teams of the organizations the person sets up, and one of them open. */
export function TeamsBoard() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const load = useCallback(async () => {
    const answer = await teamsState({ data: {} }).catch(() => FAILED);
    if (answer.ok) setState(answer);
    setError(answer.ok ? "" : answer.error);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useWindowRefresh(() => void load());

  if (!state)
    return error ? (
      <p className="text-sm text-danger">{t(error)}</p>
    ) : (
      <p className="text-sm text-muted">{t("Cargando…")}</p>
    );
  const active = state.teams.filter((team) => !team.archived);
  const archived = state.teams.filter((team) => team.archived);
  const team = state.teams.find((one) => one.id === selected) ?? null;

  return (
    <div data-ui="project-teams" className="grid items-start gap-4 @3xl:grid-cols-[18rem_1fr]">
      <div className="grid min-w-0 gap-4">
        {state.orgs.length ? (
          <NewTeam
            orgs={state.orgs}
            onMade={async (id) => {
              await load();
              setSelected(id);
            }}
          />
        ) : (
          <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">
            {t("No llevas los equipos de ninguna organización.")}
          </p>
        )}
        {state.teams.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">
            {t(
              "Un equipo reúne a personas de una organización para meterlas juntas en sus proyectos. Por sí solo no da acceso a nada.",
            )}
          </p>
        ) : (
          <>
            <TeamList teams={active} selected={selected} onSelect={setSelected} />
            {archived.length ? (
              <section>
                <h3 className="mb-2 px-1 text-xs font-semibold tracking-wider text-muted uppercase">
                  {t("Archivados")}
                </h3>
                <TeamList teams={archived} selected={selected} onSelect={setSelected} />
              </section>
            ) : null}
          </>
        )}
      </div>
      <div className="min-w-0">
        {team ? (
          <TeamDetail key={team.id} team={team} reload={load} />
        ) : state.teams.length ? (
          <p className="text-sm text-muted">{t("Elige un equipo para verlo.")}</p>
        ) : null}
      </div>
    </div>
  );
}

function NewTeam({ orgs, onMade }: { orgs: State["orgs"]; onMade: (id: string) => Promise<void> }) {
  const [orgId, setOrgId] = useState(orgs[0]?.id ?? "");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  // The organization chosen may be gone after a reload.
  const org = orgs.some((one) => one.id === orgId) ? orgId : (orgs[0]?.id ?? "");
  const make = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    const answer = await teamCreate({ data: { orgId: org, name } }).catch(() => FAILED);
    setBusy(false);
    if (!answer.ok) return said(answer);
    setName("");
    await onMade(answer.id);
  };
  return (
    <form
      onSubmit={(event) => void make(event)}
      className="grid gap-3 rounded-lg border border-line bg-surface p-3"
    >
      <h3 className="text-base font-semibold">{t("Nuevo equipo")}</h3>
      <label className="grid gap-1 text-sm">
        <span className="text-muted">{t("Organización")}</span>
        <Select value={org} onChange={setOrgId}>
          {orgs.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </Select>
      </label>
      <label className="grid gap-1 text-sm">
        <span className="text-muted">{t("Nombre")}</span>
        <input
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          className={FIELD}
        />
      </label>
      <button type="submit" disabled={busy || !name.trim()} className={PRIMARY}>
        <Plus className="size-4" />
        {busy ? t("Creando…") : t("Crear")}
      </button>
    </form>
  );
}

function TeamList({
  teams,
  selected,
  onSelect,
}: {
  teams: Team[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <ul className="grid gap-1 rounded-lg border border-line bg-surface p-2">
      {teams.map((team) => {
        const on = team.id === selected;
        return (
          <li key={team.id}>
            <button
              type="button"
              onClick={() => onSelect(team.id)}
              aria-current={on ? "true" : undefined}
              className={`grid min-h-11 w-full gap-0.5 rounded-md px-3 py-2 text-left text-sm ${
                on ? "bg-elevated text-fg" : "text-muted hover:bg-elevated hover:text-fg"
              }`}
            >
              <span className="truncate font-medium text-fg">{team.name}</span>
              <span className="truncate text-xs text-muted">
                {team.orgName} · {count(team.people.length, "person")} ·{" "}
                {count(team.projects, "project")}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function count(n: number, of: "person" | "project"): string {
  if (of === "person") return n === 1 ? t("1 persona") : t("{0} personas", { 0: n });
  return n === 1 ? t("1 proyecto") : t("{0} proyectos", { 0: n });
}

function TeamDetail({ team, reload }: { team: Team; reload: () => Promise<void> }) {
  const [draft, setDraft] = useState(team.name);
  const [adding, setAdding] = useState(false);
  /** What is being sent now; while there is something, nothing else goes. */
  const [busy, setBusy] = useState<string | null>(null);
  const sending = useRef(false);
  const inIt = useMemo(() => new Set(team.people.map((person) => person.id)), [team.people]);

  const send = async (
    what: string,
    call: () => Promise<{ ok: true } | { ok: false; error: string }>,
  ) => {
    if (sending.current) return false;
    sending.current = true;
    setBusy(what);
    const answer = await call().catch(() => FAILED);
    if (answer.ok) await reload();
    else said(answer);
    sending.current = false;
    setBusy(null);
    return answer.ok;
  };
  const update = (
    what: string,
    patch: { name?: string; leadId?: string | null; archived?: boolean },
  ) => send(what, () => teamUpdate({ data: { id: team.id, ...patch } }));
  const member = (userId: string, on: boolean) =>
    send(userId, () => teamMemberSet({ data: { id: team.id, userId, member: on } }));
  const load = useCallback(
    async (query: string): Promise<Person[]> => {
      const answer = await teamPeople({ data: { id: team.id, query } });
      if (!answer.ok) throw new Error(answer.error);
      return answer.people;
    },
    [team.id],
  );

  return (
    <div className="grid gap-4">
      <div className="grid gap-3 rounded-lg border border-line bg-surface p-4">
        <p className="text-xs text-muted">{team.orgName}</p>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim() && draft !== team.name) void update("name", { name: draft });
          }}
        >
          <label className="grid min-w-0 flex-1 basis-48 gap-1 text-sm">
            <span className="text-muted">{t("Nombre del equipo")}</span>
            <input
              value={draft}
              maxLength={80}
              onChange={(event) => setDraft(event.target.value)}
              className={FIELD}
            />
          </label>
          <button
            type="submit"
            disabled={busy !== null || !draft.trim() || draft === team.name}
            className={PRIMARY}
          >
            {busy === "name" ? t("Guardando…") : t("Guardar")}
          </button>
        </form>
        <label className="grid gap-1 text-sm">
          <span className="text-muted">{t("Quién lo lidera")}</span>
          <Select
            value={team.leadId ?? ""}
            onChange={(value) => void update("lead", { leadId: value || null })}
          >
            <option value="">{t("Nadie")}</option>
            {team.people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </Select>
        </label>
        {team.people.length === 0 ? (
          <p className="text-xs text-muted">
            {t("Pon personas en el equipo para elegir quién lo lidera.")}
          </p>
        ) : null}
        <p className="text-sm text-muted">{count(team.projects, "project")}</p>
        <div>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void update("archive", { archived: !team.archived })}
            className={PLAIN}
          >
            <Archive className="size-4" />
            {busy === "archive" ? t("Guardando…") : team.archived ? t("Recuperar") : t("Archivar")}
          </button>
        </div>
      </div>

      <section className="rounded-lg border border-line bg-surface">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <Users className="size-4 text-faint" />
          <h3 className="flex-1 text-xs font-semibold tracking-wider text-muted uppercase">
            {t("Personas")}
          </h3>
          <button type="button" onClick={() => setAdding(true)} className={PLAIN}>
            <Plus className="size-4" />
            {t("Añadir")}
          </button>
        </div>
        {team.people.length === 0 ? (
          <p className="p-4 text-sm text-muted">{t("Todavía no hay nadie en este equipo.")}</p>
        ) : (
          <ul className="divide-y divide-line">
            {team.people.map((person) => (
              <li key={person.id} className="flex items-center gap-2 px-4 py-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate">
                  {person.name}
                  {person.id === team.leadId ? (
                    <span className="ml-2 text-xs text-muted">{t("Lo lidera")}</span>
                  ) : null}
                </span>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void member(person.id, false)}
                  aria-label={t("Sacar a {0}", { 0: person.name })}
                  className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-md px-2 text-muted hover:text-danger disabled:opacity-50"
                >
                  <UserMinus className="size-4" />
                  <span className="hidden @xl:inline">
                    {busy === person.id ? t("Sacando…") : t("Sacar")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {adding ? (
        <Modal title={t("Añadir a {0}", { 0: team.name })} onClose={() => setAdding(false)}>
          <PeopleList
            load={load}
            without={inIt}
            nobody={t("Nadie más de la organización coincide.")}
            onPick={(person) => {
              void member(person.id, true).then((ok) => {
                if (ok) toast(t("{0} está en el equipo.", { 0: person.name }));
              });
            }}
          />
          {busy ? <p className="mt-2 text-sm text-muted">{t("Guardando…")}</p> : null}
          <div className="mt-4 flex justify-end">
            <button type="button" onClick={() => setAdding(false)} className={PLAIN}>
              {t("Hecho")}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
