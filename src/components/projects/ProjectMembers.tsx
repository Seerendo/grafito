import { Building2, UserPlus, UserRound, Users, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY, LEVELS } from "@/app/projects/look";
import type { Person } from "@/app/people";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import { Modal } from "@/components/ui/Modal";
import { PeopleList } from "@/components/ui/PeopleList";
import { Select } from "@/components/ui/Select";
import {
  projectCandidates,
  projectChoices,
  projectMemberAdd,
  projectMemberSet,
} from "@/server/projects.functions";
import type { CatalogRole } from "@/server/projects/catalog";
import type { MemberKind, ProjectMember } from "@/server/projects/members";
import type { ReadProject } from "@/server/projects/projects";
import { Labeled } from "./parts";

const ICONS = { user: UserRound, team: Users, org: Building2 } as const;

/** Who is in the project: people, teams and organizations, each with its role. */
export function ProjectMembers({
  project,
  me,
  onChange,
  onLeft,
}: {
  project: ReadProject;
  me: string;
  onChange: () => Promise<void>;
  onLeft: () => void;
}) {
  const [roles, setRoles] = useState<CatalogRole[]>([]);
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState<ProjectMember | null>(null);
  const [busy, setBusy] = useState("");
  const manages = project.level === 3 && !project.archived;
  useEffect(() => {
    if (!manages) return;
    void projectChoices({ data: {} })
      .catch(() => null)
      .then((answer) => answer?.ok && setRoles(answer.roles.filter((role) => !role.archived)));
  }, [manages]);
  const set = async (member: ProjectMember, roleId: string | null) => {
    setBusy(member.id);
    const answer = await projectMemberSet({
      data: { id: project.id, memberId: member.id, roleId },
    }).catch(() => null);
    setBusy("");
    setLeaving(null);
    if (!answer?.ok) return toast(t(answer?.error ?? "No se pudo completar."), "danger");
    if (roleId === null && member.subjectId === me && !manages) onLeft();
    else await onChange();
  };
  return (
    <div className="grid grid-cols-1 gap-4">
      {manages ? (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className={`${PRIMARY} justify-self-start`}
        >
          <UserPlus className="size-4" />
          {t("Añadir participante")}
        </button>
      ) : null}
      {manages ? (
        <p className="text-sm text-muted">
          {t(
            "Los administradores del sistema dirigen todos los proyectos: no hace falta añadirlos. Lo que abren sin participar queda en Auditoría.",
          )}
        </p>
      ) : null}
      <ul
        data-ui="project-members"
        className="empty:hidden divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface"
      >
        {project.members.map((member) => {
          const Icon = ICONS[member.kind];
          const mine = member.kind === "user" && member.subjectId === me;
          return (
            <li
              key={member.id}
              data-member={member.name}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-sm"
            >
              <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
              <span className="min-w-32 flex-1 [overflow-wrap:anywhere]">
                {member.name}
                {member.kind === "user" ? null : (
                  <span className="block text-xs text-muted">
                    {member.kind === "team" ? t("Equipo") : t("Organización")} ·{" "}
                    {member.people === 1 ? t("1 persona") : t("{0} personas", { 0: member.people })}
                  </span>
                )}
              </span>
              {manages ? (
                <Select
                  label={t("Papel de {0}", { 0: member.name })}
                  value={member.roleId}
                  onChange={(roleId) => void set(member, roleId)}
                  className="w-40"
                  height="h-10"
                >
                  {roles.some((role) => role.id === member.roleId) ? null : (
                    <option value={member.roleId}>{t(member.roleName)}</option>
                  )}
                  {roles.map((role) => (
                    <option key={role.id} value={role.id}>
                      {t(role.name)}
                    </option>
                  ))}
                </Select>
              ) : (
                <span className="text-muted">{t(member.roleName)}</span>
              )}
              {manages || (mine && !project.archived) ? (
                <button
                  type="button"
                  disabled={busy === member.id}
                  onClick={() => setLeaving(member)}
                  aria-label={mine ? t("Salir del proyecto") : t("Sacar a {0}", { 0: member.name })}
                  title={mine ? t("Salir del proyecto") : t("Sacar a {0}", { 0: member.name })}
                  className="grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-danger disabled:opacity-50"
                >
                  <X className="size-4" />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {adding ? (
        <Add project={project} roles={roles} onClose={() => setAdding(false)} onAdded={onChange} />
      ) : null}
      {leaving ? (
        <Sure
          title={
            leaving.subjectId === me
              ? t("Salir del proyecto")
              : t("Sacar a {0}", { 0: leaving.name })
          }
          text={
            leaving.subjectId === me
              ? t("Dejarás de verlo si no te llega por un equipo o una organización.")
              : t("Dejará de verlo, salvo que le llegue por otro camino.")
          }
          action={leaving.subjectId === me ? t("Salir") : t("Sacar")}
          onClose={() => setLeaving(null)}
          onYes={() => set(leaving, null)}
        />
      ) : null}
    </div>
  );
}

function Add({
  project,
  roles,
  onClose,
  onAdded,
}: {
  project: ReadProject;
  roles: CatalogRole[];
  onClose: () => void;
  onAdded: () => Promise<void>;
}) {
  const [kind, setKind] = useState<MemberKind>("user");
  const [chosen, setRoleId] = useState("");
  // Whoever is added works in it, unless it is said otherwise. The roles may come after this opens.
  const roleId = chosen || ((roles.find((role) => role.level === 2) ?? roles[0])?.id ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    async (query: string): Promise<Person[]> => {
      const answer = await projectCandidates({ data: { id: project.id, kind, query } });
      if (!answer.ok) throw new Error(answer.error);
      return answer.found.map((one) => ({
        id: one.id,
        name: one.name,
        loginName: one.detail,
        off: one.off ? t("Su rol no permite usar los proyectos: se cambia en Administración.") : "",
      }));
    },
    [project.id, kind],
  );
  const without = new Set(
    project.members
      .filter((member) => member.kind === kind && member.roleId === roleId)
      .map((member) => member.subjectId),
  );
  const pick = async (person: Person) => {
    if (busy) return;
    setBusy(true);
    setError("");
    const answer = await projectMemberAdd({
      data: { id: project.id, kind, subjectId: person.id, roleId },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return setError(answer?.error ?? "No se pudo completar.");
    toast(t("{0} ya está en el proyecto", { 0: person.name }));
    await onAdded();
  };
  return (
    <Modal title={t("Añadir participante")} onClose={onClose}>
      <div data-ui="project-add" className="grid gap-4">
        <div className="grid gap-4 @md:grid-cols-2">
          <Labeled label={t("Qué añadir")}>
            <Select value={kind} onChange={(value) => setKind(value as MemberKind)}>
              <option value="user">{t("Una persona")}</option>
              <option value="team">{t("Un equipo")}</option>
              <option value="org">{t("Una organización")}</option>
            </Select>
          </Labeled>
          <Labeled label={t("Con el papel de")}>
            <Select value={roleId} onChange={setRoleId}>
              {roles.map((role) => (
                <option key={role.id} value={role.id}>
                  {t(role.name)} · {t(LEVELS[role.level] ?? "")}
                </option>
              ))}
            </Select>
          </Labeled>
        </div>
        <div aria-busy={busy}>
          {roleId ? (
            <PeopleList
              key={kind}
              load={load}
              nobody={t("No hay nadie más.")}
              without={without}
              onPick={(person) => void pick(person)}
            />
          ) : (
            <p className="text-sm text-muted">{t("Cargando…")}</p>
          )}
        </div>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        ) : null}
        <button type="button" onClick={onClose} className={`${PLAIN} justify-self-end`}>
          {t("Listo")}
        </button>
      </div>
    </Modal>
  );
}
