import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { FIELD, KINDS, PLAIN, PRIMARY } from "@/app/projects/look";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { withPaths } from "@/domain/orgs";
import { cleanCode } from "@/domain/projects/refs";
import {
  projectChoices,
  projectCode,
  projectCreate,
  projectsList,
} from "@/server/projects.functions";
import type { ListedProject, ProjectKind } from "@/server/projects/projects";
import { Labeled } from "./parts";

/** Making a project, a program, a portfolio or a template. It starts private. */
export function NewProject({
  template,
  parent,
  onClose,
  onMade,
}: {
  template: boolean;
  /** Made inside this one. */
  parent?: { id: string; name: string; orgId: string };
  onClose: () => void;
  onMade: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  /** Once somebody writes it, the name no longer changes it. */
  const typed = useRef(false);
  const [kind, setKind] = useState<ProjectKind>("project");
  const [orgId, setOrgId] = useState(parent?.orgId ?? "");
  const [parentId, setParentId] = useState(parent?.id ?? "");
  const [templateId, setTemplateId] = useState("");
  const [orgs, setOrgs] = useState<{ id: string; path: string }[] | null>(null);
  const [parents, setParents] = useState<ListedProject[]>([]);
  const [templates, setTemplates] = useState<ListedProject[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void projectChoices({ data: {} })
      .catch(() => null)
      .then((answer) => {
        if (!answer?.ok) return setError(answer?.error ?? "No se pudo completar.");
        const found = withPaths(answer.orgs);
        setOrgs(found);
        setOrgId((before) =>
          found.some((org) => org.id === before) ? before : (found[0]?.id ?? ""),
        );
      });
    for (const templates of [false, true])
      void projectsList({ data: { templates } })
        .catch(() => null)
        .then((answer) => {
          if (!answer?.ok) return;
          if (templates) setTemplates(answer.projects);
          else setParents(answer.projects.filter((project) => project.level === 3));
        });
  }, []);
  useEffect(() => {
    if (typed.current || !name.trim()) return;
    let live = true;
    const timer = setTimeout(() => {
      void projectCode({ data: { name } })
        .catch(() => null)
        .then((answer) => {
          if (live && answer?.ok && !typed.current) setCode(answer.code);
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [name]);
  const shownParents = useMemo(
    () =>
      parent && !parents.some((one) => one.id === parent.id)
        ? [{ id: parent.id, name: parent.name }, ...parents]
        : parents,
    [parent, parents],
  );

  const make = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    const answer = await projectCreate({
      data: {
        name,
        code,
        kind,
        orgId,
        parentId: parentId || null,
        templateId: templateId || null,
        template,
      },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onMade(answer.id);
    else setError(answer?.error ?? "No se pudo completar.");
  };
  return (
    <Modal title={template ? t("Nueva plantilla") : t("Nuevo proyecto")} onClose={onClose} keepOpen>
      <form onSubmit={(event) => void make(event)} data-ui="project-new" className="grid gap-4">
        <Labeled label={t("Nombre")}>
          <input
            autoFocus
            required
            value={name}
            maxLength={160}
            onChange={(event) => setName(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Código")}>
          <input
            required
            value={code}
            maxLength={10}
            onChange={(event) => {
              typed.current = true;
              setCode(cleanCode(event.target.value));
            }}
            aria-describedby="project-code-says"
            className={`${FIELD} font-mono`}
          />
          <span id="project-code-says" className="text-xs text-faint">
            {t("Irá delante de cada tarea, como en {0}. Es único en toda la instalación.", {
              0: `${code || "MPI"}-0042`,
            })}
          </span>
        </Labeled>
        <Labeled label={t("Organización")}>
          <Select value={orgId} onChange={setOrgId}>
            {(orgs ?? []).map((org) => (
              <option key={org.id} value={org.id}>
                {org.path}
              </option>
            ))}
          </Select>
          {orgs && !orgs.length ? (
            <span className="text-xs text-danger">
              {t("No estás en ninguna organización que tenga proyectos.")}
            </span>
          ) : null}
        </Labeled>
        {template ? null : (
          <>
            <Labeled label={t("Qué es")}>
              <Select value={kind} onChange={(value) => setKind(value as ProjectKind)}>
                {Object.entries(KINDS).map(([id, label]) => (
                  <option key={id} value={id}>
                    {t(label)}
                  </option>
                ))}
              </Select>
            </Labeled>
            {shownParents.length ? (
              <Labeled label={t("Dentro de")}>
                <Select value={parentId} onChange={setParentId}>
                  <option value="">{t("Ninguno")}</option>
                  {shownParents.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </Select>
              </Labeled>
            ) : null}
            {templates.length ? (
              <Labeled label={t("Empezar desde una plantilla")}>
                <Select value={templateId} onChange={setTemplateId}>
                  <option value="">{t("Ninguna")}</option>
                  {templates.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </Select>
              </Labeled>
            ) : null}
          </>
        )}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !name.trim() || !orgId} className={PRIMARY}>
            {t("Crear")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
