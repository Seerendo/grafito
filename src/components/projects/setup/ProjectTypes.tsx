import { ListTree } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import { DOT } from "@/app/projects/look";
import { QUIET, SECTION, useSender, useSetup, type SetupType } from "@/app/projects/setup";
import { iconOf } from "@/app/projects/work";
import { projectTypeUse } from "@/server/work-setup.functions";
import { Alert } from "./Bits";
import { FormEditor } from "./FormEditor";

/** Which types of package a project uses, and what it changes in their forms. */
export function ProjectTypes({ projectId, locked }: { projectId: string; locked: boolean }) {
  const { setup, error, load } = useSetup(projectId);
  const { busy, send } = useSender(load);
  const [form, setForm] = useState<SetupType | null>(null);
  if (!setup)
    return (
      <section data-ui="project-types" className={SECTION}>
        <h2 className="text-base font-semibold">{t("Tipos de paquetes")}</h2>
        {error ? <Alert text={error} /> : <p className="text-sm text-muted">{t("Cargando…")}</p>}
      </section>
    );
  const used = new Map(setup.used.map((one) => [one.typeId, one]));
  const shown = setup.types.filter((type) => !type.archived || used.has(type.id));
  const flowName = (id: string) => setup.flows.find((flow) => flow.id === id)?.name ?? "—";
  return (
    <section data-ui="project-types" className={SECTION}>
      <h2 className="text-base font-semibold">{t("Tipos de paquetes")}</h2>
      <p className="text-sm text-muted">
        {t("Los que se pueden crear en este proyecto, cada uno con su flujo.")}
      </p>
      <Alert text={error} />
      <ul className="divide-y divide-line">
        {shown.map((type) => {
          const Icon = iconOf(type.icon);
          const use = used.get(type.id);
          const name = t(type.name);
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
                <p className={`truncate ${use ? "text-fg" : "text-faint"}`}>{name}</p>
                <p className="text-xs text-faint">
                  {use
                    ? t("Versión {0} de {1}", { 0: use.number, 1: flowName(use.flowId) })
                    : t("No se usa en este proyecto")}
                </p>
              </div>
              {use ? (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => setForm(type)}
                  aria-label={t("Formulario de {0} en este proyecto", { 0: name })}
                  className={QUIET}
                >
                  <ListTree className="size-4" />
                  <span className="hidden @xl:inline">{t("Formulario en este proyecto")}</span>
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy !== null || locked || (!use && type.archived)}
                onClick={() =>
                  void send(type.id, () =>
                    projectTypeUse({ data: { projectId, typeId: type.id, on: !use } }),
                  )
                }
                aria-label={
                  use
                    ? t("Quitar {0} de este proyecto", { 0: name })
                    : t("Activar {0} en este proyecto", { 0: name })
                }
                className={QUIET}
              >
                {busy === type.id ? t("Guardando…") : use ? t("Quitar") : t("Activar")}
              </button>
            </li>
          );
        })}
      </ul>
      {form ? (
        <FormEditor
          setup={setup}
          type={form}
          projectId={projectId}
          locked={locked}
          onClose={() => setForm(null)}
          onSaved={load}
        />
      ) : null}
    </section>
  );
}
