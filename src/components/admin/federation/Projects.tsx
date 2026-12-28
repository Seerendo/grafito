import { useEffect, useState } from "react";
import { intl, t } from "@/app/i18n";
import type { Capability } from "@/domain/federation/capabilities";
import { askProjectsEverywhere } from "@/server/federation.functions";
import { PLAIN, projectFacts, type ProjectRow, when } from "./board";
import { Card } from "./shared";

/**
 * The projects of all the nodes that show them, asked when it is opened. Each node measures its
 * progress its own way, so only counts are added up: an average of percentages would lie.
 */

type Answers = Extract<Awaited<ReturnType<typeof askProjectsEverywhere>>, { ok: true }>["nodes"];
type Listed = ProjectRow & { node: string };

const READ: Capability = "federation.projects.read";

export function FederatedProjects({ nodes }: { nodes: { askable: Capability[] }[] }) {
  const [open, setOpen] = useState(false);
  if (!nodes.some((node) => node.askable.includes(READ))) return null;
  return (
    <Card title={t("Proyectos federados")}>
      <p className="text-sm text-muted">
        {t(
          "Lo que cada instancia muestra, preguntado ahora: aquí no se guarda. Solo se suman cantidades, porque cada una mide el avance a su manera.",
        )}
      </p>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={PLAIN}>
        {open ? t("Cerrar") : t("Preguntar a las instancias")}
      </button>
      {open ? <Gathered /> : null}
    </Card>
  );
}

function Gathered() {
  const [answers, setAnswers] = useState<Answers | null>(null);
  const [at, setAt] = useState(0);
  const [error, setError] = useState("");
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let left = false;
    setAnswers(null);
    setError("");
    askProjectsEverywhere().then(
      (answer) => {
        if (left) return;
        if (!answer.ok) return setError(answer.error);
        setAnswers(answer.nodes);
        setAt(Date.now());
      },
      () => left || setError("No se pudo preguntar a las instancias."),
    );
    return () => {
      left = true;
    };
  }, [turn]);
  if (error)
    return (
      <p role="alert" className="text-sm text-danger">
        {t(error)}
      </p>
    );
  if (!answers) return <p className="text-sm text-muted">{t("Preguntando a las instancias…")}</p>;
  const answered = answers.flatMap((node) => (node.ok ? [node] : []));
  const silent = answers.flatMap((node) => (node.ok ? [] : [node]));
  const listed: Listed[] = answered.flatMap((node) =>
    node.data.rows.map((row) => ({ ...row, node: node.name })),
  );
  return (
    <div data-ui="federated-projects" className="space-y-4" aria-live="polite">
      {listed.length === 0 ? (
        <p className="text-sm text-muted">{t("Ninguna instancia muestra proyectos todavía.")}</p>
      ) : (
        groupsOf(listed).map(([program, rows]) => (
          <Group key={program} program={program} rows={rows} />
        ))
      )}
      {answered
        .filter((node) => node.data.more)
        .map((node) => (
          <p key={node.id} className="text-xs text-muted">
            {t("«{0}» tiene más proyectos: ábrela en Instancias para verlos todos.", {
              0: node.name,
            })}
          </p>
        ))}
      {silent.length ? (
        <div className="space-y-1 text-sm">
          <p className="font-medium">{t("No respondieron")}</p>
          <ul className="list-disc pl-5 text-muted">
            {silent.map((node) => (
              <li key={node.id}>
                {node.name}: {t(node.error)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 text-xs text-faint">
          {t("Preguntado {0}. No se guarda aquí.", { 0: when(at) })}
        </p>
        <button type="button" onClick={() => setTurn(turn + 1)} className={PLAIN}>
          {t("Actualizar")}
        </button>
      </div>
    </div>
  );
}

/** By the program each node wrote, those without one last. */
function groupsOf(rows: readonly Listed[]): [string, Listed[]][] {
  const groups = new Map<string, Listed[]>();
  for (const row of rows) groups.set(row.program, [...(groups.get(row.program) ?? []), row]);
  return [...groups].sort(([a], [b]) => (!a ? 1 : !b ? -1 : a.localeCompare(b, intl())));
}

/** Counts only; what a node says that cannot be is not added. */
const sum = (rows: readonly Listed[], of: (row: Listed) => number | null) =>
  rows.reduce((total, row) => total + Math.max(0, of(row) ?? 0), 0);

function Group({ program, rows }: { program: string; rows: Listed[] }) {
  const totals = [
    t("{0} proyectos", { 0: rows.length }),
    t("Hitos: {0} de {1}", {
      0: sum(rows, (row) => row.milestones.done),
      1: sum(rows, (row) => row.milestones.total),
    }),
    t("Entregables: {0} de {1}, {2} aprobados", {
      0: sum(rows, (row) => row.deliverables.done),
      1: sum(rows, (row) => row.deliverables.total),
      2: sum(rows, (row) => row.deliverables.approved),
    }),
    t("{0} incidencias abiertas", { 0: sum(rows, (row) => row.incidents.open) }),
    t("{0} riesgos abiertos", { 0: sum(rows, (row) => row.risks.open) }),
    t("{0} paquetes con retraso", { 0: sum(rows, (row) => row.schedule.lateOpen) }),
  ];
  return (
    <section data-program={program} className="space-y-2">
      <h3 className="text-sm font-medium">{program || t("Sin programa")}</h3>
      <p className="text-xs text-muted">{totals.join(" · ")}</p>
      <ul className="divide-y divide-line text-sm">
        {rows.map((row) => (
          <li key={`${row.node} ${row.id}`} className="py-2">
            <p className="break-words">
              {[row.code, row.name].filter(Boolean).join(" · ")}
              <span className="ml-2 text-xs text-muted">{row.node}</span>
            </p>
            <p className="text-xs break-words text-muted">{projectFacts(row).join(" · ")}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
