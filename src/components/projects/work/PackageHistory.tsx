import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, showDay, showTime } from "@/app/projects/look";
import { CODE_EVENT } from "@/app/projects/code-look";
import { DAYS, PLAN_CHOICES } from "@/app/projects/package-form";
import { fieldLabel, PURPOSE_LABEL, showMinutes, tried } from "@/app/projects/work";
import { Sure } from "@/components/chat/Sure";
import { LEVEL_LABEL } from "@/domain/classification";
import type { CodeEvent } from "@/domain/projects/code";
import type { PersonRole, Purpose } from "@/domain/projects/package";
import { packageChanges, packageRedact } from "@/server/packages.functions";
import type { ProjectChange } from "@/server/projects/projects";

const SAYS: Record<string, string> = {
  created: "{0} creó el paquete",
  imported: "{0} lo trajo de otra herramienta",
  updated: "{0} cambió el paquete",
  "moved-state": "{0} lo pasó a {1}",
  moved: "{0} lo trajo de otro proyecto: antes era {1}",
  deleted: "{0} lo llevó a la papelera",
  undeleted: "{0} lo recuperó de la papelera",
  "person-added": "{0} añadió a {1} como {2}",
  "person-removed": "{0} quitó a {1} como {2}",
  "relation-added": "{0} añadió la relación «{1}» con {2}",
  "relation-removed": "{0} quitó la relación «{1}» con {2}",
  planned: "El plan movió sus fechas, por un cambio de {0}",
  "dependency-added": "{0} añadió la dependencia «{1}» con {2}",
  "dependency-changed": "{0} cambió la dependencia: ahora es «{1}» con {2}",
  "dependency-removed": "{0} quitó la dependencia «{1}» con {2}",
  "comment-changed": "{0} corrigió un comentario",
  "comment-removed": "{0} eliminó un comentario",
  "document-added": "{0} añadió un documento ({1})",
  "document-removed": "{0} quitó un documento ({1})",
  redacted: "Esta entrada se vació",
  redaction: "{0} vació una entrada del historial",
  "approval-asked": "{0} pidió aprobar «{1}»",
  "approval-yes": "{0} aprobó «{1}»",
  "approval-no": "{0} rechazó «{1}»",
  "approval-withdrawn": "{0} retiró la petición de aprobación",
  "evidence-added": "{0} añadió una evidencia: {1}",
  "file-added": "{0} añadió el archivo {1}",
  "file-removed": "{0} quitó el archivo {1}",
  code: "{1}: {2}",
  cited: "{0} citó un paquete de {1}",
  uncited: "{0} quitó la cita de un paquete de {1}",
  "sla-first-warned": "Queda poco para responder a tiempo",
  "sla-first-breached": "Pasó el plazo de la primera respuesta",
  "sla-solve-warned": "Queda poco para resolverlo a tiempo",
  "sla-solve-breached": "Pasó el plazo para resolverlo",
  "finding-gone": "{0} ya no lo ve",
  "finding-back": "{0} lo vuelve a ver",
};

const ROLE_ONE: Record<PersonRole, string> = {
  collaborator: "colaborador",
  reviewer: "revisor",
  approver: "aprobador",
  watcher: "seguidor",
};

/** Long texts say that they changed, and show what they said before; the rest, from what to what. */
const LONG = new Set(["description", "acceptance", "comment"]);
/** What may hold something that should not have been written, such as a password. */
const holdsText = (field: string) =>
  LONG.has(field) || field === "title" || field === "note" || field.startsWith("fields.");

type Value = ProjectChange["changes"][number]["to"];

/** What whoever voted said. */
const noteOf = (entry: ProjectChange): string => {
  const note = entry.changes.find((one) => one.field === "note")?.to;
  return typeof note === "string" ? note : "";
};

function shown(field: string, value: Value): string {
  if (value === null || value === undefined || value === "") {
    return field === "classification" ? t("La del proyecto") : "—";
  }
  if (Array.isArray(value)) return value.join(", ") || "—";
  if (typeof value === "boolean") return value ? t("Sí") : t("No");
  if (field === "classification") return t(LEVEL_LABEL[value as keyof typeof LEVEL_LABEL] ?? value);
  if (DAYS.has(field)) return showDay(String(value));
  if (field.endsWith("Minutes")) return showMinutes(Number(value));
  if (PLAN_CHOICES[field]) return t(PLAN_CHOICES[field][String(value)] ?? String(value));
  if (field === "role") return t(ROLE_ONE[value as PersonRole] ?? value);
  if (field === "purpose") return t(PURPOSE_LABEL[value as Purpose] ?? value);
  return /^(status|type|priority|severity|resolution)Id$|^relation$/.test(field)
    ? t(String(value))
    : String(value);
}

/** What happened in a package, the latest first. Folded until it is opened. */
export function PackageHistory({
  id,
  manages,
  stamp,
}: {
  id: string;
  manages: boolean;
  /** Changes when the package is read again. */
  stamp: number;
}) {
  const [open, setOpen] = useState(false);
  const [changes, setChanges] = useState<ProjectChange[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [emptying, setEmptying] = useState<number | null>(null);
  const load = useCallback(
    async (before?: number) => {
      const answer = await packageChanges({ data: { id, before } }).catch(() => null);
      setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
      if (!answer?.ok) return;
      setChanges((old) => (before && old ? [...old, ...answer.changes] : answer.changes));
      setMore(answer.more);
    },
    [id],
  );
  useEffect(() => {
    if (open) void load();
  }, [open, load, stamp]);

  const said = (entry: ProjectChange) => {
    const value = (field: string) => {
      const change = entry.changes.find((one) => one.field === field);
      return change ? shown(field, change.to ?? change.from) : "";
    };
    const vars: Record<string, string> = { 0: entry.actorName || t("Alguien") };
    if (entry.kind === "moved-state") vars[1] = value("statusId");
    if (entry.kind === "moved") vars[1] = shown("ref", entry.changes[0]?.from);
    if (entry.kind.startsWith("person-"))
      Object.assign(vars, { 1: value("userId"), 2: value("role") });
    if (entry.kind.startsWith("relation-"))
      Object.assign(vars, { 1: value("relation"), 2: value("package") });
    if (entry.kind.startsWith("dependency-"))
      Object.assign(vars, { 1: t(value("dependency")), 2: value("package") });
    if (entry.kind.startsWith("document-")) vars[1] = value("purpose");
    if (entry.kind.startsWith("approval-")) vars[1] = value("transition");
    if (entry.kind.endsWith("cited")) vars[1] = value("instance") || t("Otra instancia");
    if (entry.kind.startsWith("file-") || entry.kind === "evidence-added") {
      const file = entry.changes.find((one) => one.field === "file");
      vars[1] = String(file?.to ?? file?.from ?? "—");
    }
    if (entry.kind === "code")
      Object.assign(vars, {
        1: t(CODE_EVENT[value("code") as CodeEvent] ?? ""),
        2: value("title"),
      });
    return t(SAYS[entry.kind] ?? "{0} hizo un cambio", vars);
  };
  const listed = (entry: ProjectChange) =>
    ["updated", "created", "imported", "moved-state", "moved", "undeleted", "planned"].includes(
      entry.kind,
    )
      ? entry.changes.filter((one) => one.field !== "statusId" && one.field !== "ref")
      : entry.kind === "comment-changed"
        ? entry.changes
        : [];
  const line = (change: ProjectChange["changes"][number]) => {
    if (change.field === "approval") return t("La aprobación que esperaba dejó de valer");
    const label =
      change.field === "comment" ? t("Comentario") : (change.label ?? t(fieldLabel(change.field)));
    return LONG.has(change.field)
      ? label
      : `${label}: ${shown(change.field, change.from)} → ${shown(change.field, change.to)}`;
  };
  return (
    <details
      data-ui="work-history"
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group/history"
    >
      <summary className="flex h-11 cursor-pointer list-none items-center gap-1 text-base font-semibold">
        <ChevronRight
          aria-hidden="true"
          className="size-4 text-muted group-open/history:rotate-90"
        />
        {t("Historial")}
      </summary>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : !changes ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : (
        <div className="grid gap-4">
          <ol className="grid gap-4">
            {changes.map((entry) => (
              <li key={entry.id} className="border-l-2 border-line pl-4 text-sm">
                <p>{said(entry)}</p>
                <time className="text-xs text-faint">{showTime(entry.at)}</time>
                {listed(entry).length ? (
                  <ul className="mt-1 grid gap-0.5 text-muted">
                    {listed(entry).map((change) => (
                      <li key={change.field} className="[overflow-wrap:anywhere]">
                        {line(change)}
                        {LONG.has(change.field) && change.from ? (
                          <details className="mt-1">
                            <summary className="flex h-11 cursor-pointer items-center text-xs">
                              {t("Ver el antes")}
                            </summary>
                            <p className="rounded-md bg-inset p-3 text-xs whitespace-pre-wrap">
                              {String(change.from)}
                            </p>
                          </details>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {noteOf(entry) ? (
                  <p className="mt-1 whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
                    {noteOf(entry)}
                  </p>
                ) : null}
                {manages && entry.changes.some((one) => holdsText(one.field)) ? (
                  <button
                    type="button"
                    onClick={() => setEmptying(entry.id)}
                    className="mt-1 h-11 rounded-md px-3 text-xs text-muted hover:bg-elevated hover:text-danger"
                  >
                    {t("Vaciar esta entrada")}
                  </button>
                ) : null}
              </li>
            ))}
          </ol>
          {more ? (
            <button type="button" onClick={() => void load(changes.at(-1)?.id)} className={PLAIN}>
              {t("Ver anteriores")}
            </button>
          ) : null}
        </div>
      )}
      {emptying !== null ? (
        <Sure
          title={t("Vaciar esta entrada")}
          text={t(
            "Se borra lo que dice, para siempre: sirve para lo que no debió escribirse, como una contraseña. Queda escrito quién la vació.",
          )}
          action={t("Vaciar")}
          onClose={() => setEmptying(null)}
          onYes={async () => {
            if (await tried(packageRedact({ data: { id, changeId: emptying } }))) await load();
            setEmptying(null);
          }}
        />
      ) : null}
    </details>
  );
}
