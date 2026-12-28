import { ArrowLeft, Crosshair, ExternalLink, Plus, Waypoints } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { AROUND_LOOK, EDGE_NAME } from "@/app/projects/around";
import { showInPage } from "@/app/projects/in-page";
import { PLAIN } from "@/app/projects/look";
import { toast } from "@/app/toast";
import {
  AROUND,
  joined,
  parseCenter,
  standsOut,
  type Around,
  type AroundKind,
  type AroundNode,
} from "@/domain/projects/around";
import { workAround } from "@/server/work-graph.functions";
import { Dot } from "../parts";
import { AroundDrawing } from "./AroundDrawing";

type Found = Around & { center: string; more: boolean; waiting: boolean };
const canCenter = (kind: AroundNode["kind"]): kind is AroundKind =>
  (AROUND as readonly string[]).includes(kind);

/** What is around somebody or something: drawn, and written beside it. */
export function AroundBoard({
  center,
  onCenter,
  onOpen,
  onProject,
  onBack,
}: {
  /** `person:…`, `package:…`, `project:…` or `team:…`. */
  center: string;
  onCenter: (center: string) => void;
  onOpen: (ref: string) => void;
  onProject: (id: string) => void;
  onBack?: () => void;
}) {
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState("");
  const [closed, setClosed] = useState(false);
  const [selected, setSelected] = useState(center);
  const [busy, setBusy] = useState(false);
  const detail = useRef<HTMLDivElement>(null);
  const ask = useCallback(
    async (key: string) => {
      const what = parseCenter(key);
      if (!what) return { found: null, error: "Eso no existe o no puedes verlo." };
      const answer = await workAround({ data: { ...what, closed } }).catch(() => null);
      return answer?.ok
        ? { found: answer.found as Found, error: "" }
        : { found: null, error: answer?.error ?? "No se pudo completar." };
    },
    [closed],
  );
  useEffect(() => {
    let here = true;
    void ask(center).then((answer) => {
      if (!here) return;
      setFound(answer.found);
      setError(answer.error);
    });
    return () => void (here = false);
  }, [ask, center]);

  const widen = async (key: string) => {
    setBusy(true);
    const more = await ask(key);
    setBusy(false);
    setError(more.error);
    if (!more.found || !found) return;
    const all = joined(found, more.found);
    const added = all.nodes.length - found.nodes.length;
    setFound({ ...found, ...all, more: found.more || more.found.more });
    toast(
      added === 0
        ? t("No tiene nada que no estuviera ya en el dibujo.")
        : added === 1
          ? t("Se añadió 1 elemento al dibujo.")
          : t("Se añadieron {0} elementos al dibujo.", { 0: added }),
    );
  };
  const node = found?.nodes.find((one) => one.key === selected) ?? null;
  const title = found?.nodes.find((one) => one.key === center);
  const go = (one: AroundNode) =>
    one.kind === "package" ? onOpen(one.ref!) : one.kind === "project" ? onProject(one.id) : null;

  return (
    <div data-ui="work-around" className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {onBack ? (
          <button type="button" onClick={onBack} className={PLAIN}>
            <ArrowLeft className="size-4" />
            {t("Volver")}
          </button>
        ) : null}
        <h2 className="flex min-w-48 flex-1 items-center gap-2 text-base font-semibold">
          <Waypoints aria-hidden="true" className="size-4 shrink-0" />
          <span className="[overflow-wrap:anywhere]">
            {title ? t("Relaciones de {0}", { 0: title.name }) : t("Relaciones")}
          </span>
        </h2>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={closed}
            onChange={(event) => setClosed(event.target.checked)}
            className="size-4 accent-[var(--color-accent)]"
          />
          {t("También lo cerrado")}
        </label>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      {!found ? (
        error ? null : (
          <p className="text-sm text-muted">{t("Cargando…")}</p>
        )
      ) : (
        <>
          {found.more || found.waiting ? (
            <p role="status" className="text-sm text-muted">
              {found.more ? t("Hay más de lo que cabe: abre uno para ver lo suyo.") : null}{" "}
              {found.waiting ? t("Hay cambios que aún no han llegado al grafo.") : null}
            </p>
          ) : null}
          <div className="grid min-w-0 items-start gap-4 @4xl:grid-cols-[minmax(0,1fr)_20rem]">
            <AroundDrawing
              key={center}
              found={found}
              center={center}
              selected={selected}
              onSelect={setSelected}
              onDetail={() => {
                if (!detail.current) return;
                showInPage(detail.current, 8);
                detail.current.focus({ preventScroll: true });
              }}
            />
            <div ref={detail} tabIndex={-1} className="grid min-w-0 gap-4 outline-none">
              {node ? (
                <Detail
                  node={node}
                  found={found}
                  busy={busy}
                  onSelect={setSelected}
                  onGo={node.kind === "package" || node.kind === "project" ? () => go(node) : null}
                  onCenter={
                    canCenter(node.kind) && node.key !== center ? () => onCenter(node.key) : null
                  }
                  onWiden={
                    canCenter(node.kind) && node.key !== center ? () => void widen(node.key) : null
                  }
                />
              ) : null}
              <StandsOut found={found} onSelect={setSelected} />
            </div>
          </div>
          <Everything found={found} selected={selected} onSelect={setSelected} />
        </>
      )}
    </div>
  );
}

/** What «Añadir sus relaciones» brings into the drawing. */
const WIDENS: Partial<Record<AroundNode["kind"], string>> = {
  project: "Suma al dibujo sus paquetes, participantes, versiones y proyectos relacionados.",
  package: "Suma al dibujo sus personas, su proyecto y los paquetes con los que se relaciona.",
  person: "Suma al dibujo sus proyectos, equipos y los paquetes que lleva.",
  team: "Suma al dibujo sus personas, proyectos y los paquetes que lleva.",
};

function NodeButton({
  node,
  selected,
  onSelect,
  children,
}: {
  node: AroundNode;
  selected?: boolean;
  onSelect: (key: string) => void;
  children?: React.ReactNode;
}) {
  const { icon: Icon, color, one } = AROUND_LOOK[node.kind];
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onSelect(node.key)}
      className={`flex min-h-10 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-elevated ${
        selected ? "bg-elevated" : ""
      }`}
    >
      <Icon role="img" aria-label={t(one)} className="size-4 shrink-0" style={{ color }} />
      {node.ref ? <span className="shrink-0 font-mono text-xs text-muted">{node.ref}</span> : null}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{node.name}</span>
      {children}
    </button>
  );
}

function Detail({
  node,
  found,
  busy,
  onSelect,
  onGo,
  onCenter,
  onWiden,
}: {
  node: AroundNode;
  found: Around;
  busy: boolean;
  onSelect: (key: string) => void;
  onGo: (() => void) | null;
  onCenter: (() => void) | null;
  onWiden: (() => void) | null;
}) {
  const byKey = useMemo(() => new Map(found.nodes.map((one) => [one.key, one])), [found.nodes]);
  const groups = new Map<string, AroundNode[]>();
  for (const { from, to, label } of found.edges) {
    if (from !== node.key && to !== node.key) continue;
    const other = byKey.get(from === node.key ? to : from);
    const name = EDGE_NAME[label]?.[from === node.key ? 0 : 1] ?? label;
    if (other) groups.set(name, [...(groups.get(name) ?? []), other]);
  }
  return (
    <section
      data-ui="around-detail"
      className="grid gap-3 rounded-xl border border-line bg-surface p-4"
    >
      <div>
        <p className="text-xs text-muted">
          {t(node.milestone ? "Hito" : AROUND_LOOK[node.kind].one)}
          {node.ref ? ` · ${node.ref}` : ""}
        </p>
        <h3 className="font-semibold [overflow-wrap:anywhere]">{node.name}</h3>
        {node.state ? (
          <p className="mt-1 flex flex-wrap gap-x-3 text-sm text-muted">
            <Dot tag={node.state} />
            {node.blocked ? <span className="text-danger">{t("Bloqueado")}</span> : null}
            {node.assigned || node.closed ? null : <span>{t("Sin asignar")}</span>}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2 empty:hidden">
        {onGo ? (
          <button type="button" onClick={onGo} className={PLAIN}>
            <ExternalLink className="size-4" />
            {t("Abrir")}
          </button>
        ) : null}
        {onCenter ? (
          <button type="button" onClick={onCenter} className={PLAIN}>
            <Crosshair className="size-4" />
            {t("Poner en el centro")}
          </button>
        ) : null}
        {onWiden ? (
          <button type="button" disabled={busy} onClick={onWiden} className={PLAIN}>
            <Plus className="size-4" />
            {t("Añadir sus relaciones")}
          </button>
        ) : null}
      </div>
      {onWiden ? (
        <p className="text-xs text-muted">
          {t(WIDENS[node.kind] ?? "Suma al dibujo lo que está unido a esto.")}{" "}
          {t("Lo que ya está dibujado se queda.")}
        </p>
      ) : null}
      {[...groups].map(([name, nodes]) => (
        <div key={name}>
          <p className="text-xs text-muted">
            {t(name)} ({nodes.length})
          </p>
          <ul className="max-h-60 overflow-y-auto">
            {nodes.map((one) => (
              <li key={one.key}>
                <NodeButton node={one} onSelect={onSelect} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/** Where the work meets, of what is drawn. It is about the work and not about how anybody works. */
function StandsOut({ found, onSelect }: { found: Around; onSelect: (key: string) => void }) {
  const out = useMemo(() => standsOut(found), [found]);
  const byKey = useMemo(() => new Map(found.nodes.map((one) => [one.key, one])), [found.nodes]);
  const row = (key: string, more?: string) => {
    const node = byKey.get(key);
    return node ? (
      <li key={`${key} ${more ?? ""}`}>
        <NodeButton node={node} onSelect={onSelect}>
          {more ? <span className="shrink-0 text-xs text-muted">{more}</span> : null}
        </NodeButton>
      </li>
    ) : null;
  };
  const name = (key: string) => byKey.get(key)?.name ?? "";
  const parts: [string, React.ReactNode[]][] = [
    ["Bloqueados", out.blocked.map((key) => row(key))],
    ["Sin responsable", out.unassigned.map((key) => row(key))],
    [
      "Un equipo espera a otro",
      out.teams.map((one) =>
        row(one.packages[0]!, t("{0} espera a {1}", { 0: name(one.from), 1: name(one.to) })),
      ),
    ],
    [
      "Proyectos relacionados",
      out.projects.map((one) => row(one.a, `${name(one.b)} (${one.ties})`)),
    ],
    [
      "Puntos de coordinación",
      out.meeting.map((one) => row(one.key, t("{0} proyectos", { 0: one.projects.length }))),
    ],
    [
      "Paquetes abiertos por persona",
      out.loaded.slice(0, 10).map((one) => row(one.key, String(one.count))),
    ],
  ];
  const shown = parts.filter(([, rows]) => rows.length);
  if (!shown.length) return null;
  return (
    <section
      data-ui="around-out"
      className="grid gap-3 rounded-xl border border-line bg-surface p-4"
    >
      <h3 className="text-base font-semibold">{t("Qué destaca")}</h3>
      <p className="text-sm text-muted">
        {t("De lo que se ve aquí. No dice nada de cómo trabaja nadie.")}
      </p>
      {shown.map(([title, rows]) => (
        <details key={title}>
          <summary className="cursor-pointer py-1 text-sm">
            {t(title)} ({rows.length})
          </summary>
          <ul className="max-h-60 overflow-y-auto">{rows}</ul>
        </details>
      ))}
    </section>
  );
}

/** The same without a drawing: what there is in each project, and the rest by what it is. */
function Everything({
  found,
  selected,
  onSelect,
}: {
  found: Around;
  selected: string;
  onSelect: (key: string) => void;
}) {
  const projects = found.nodes.filter((node) => node.kind === "project");
  const here = new Set(projects.map((node) => node.id));
  const inside = (id: string) => (node: AroundNode) =>
    node.kind === "package" && node.projectId === id;
  const list = (nodes: AroundNode[]) => (
    <ul className="ml-3 border-l border-line pl-2">
      {nodes.map((node) => (
        <li key={node.key}>
          <NodeButton node={node} selected={node.key === selected} onSelect={onSelect}>
            {node.state ? (
              <span className="shrink-0 text-xs text-muted">
                <Dot tag={node.state} />
              </span>
            ) : null}
          </NodeButton>
        </li>
      ))}
    </ul>
  );
  const rest = (["person", "team", "org", "version", "repository", "document"] as const).flatMap(
    (kind) => {
      const nodes = found.nodes.filter((node) => node.kind === kind);
      return nodes.length ? [{ kind, nodes }] : [];
    },
  );
  const loose = found.nodes.filter((node) => node.kind === "package" && !here.has(node.projectId!));
  return (
    <section data-ui="around-list" className="rounded-xl border border-line bg-surface p-4">
      <h3 className="mb-2 text-base font-semibold">{t("En lista")}</h3>
      <div className="grid items-start gap-x-6 gap-y-3 @3xl:grid-cols-2">
        {projects.map((project) => (
          <div key={project.key} className="min-w-0">
            <NodeButton node={project} selected={project.key === selected} onSelect={onSelect} />
            {list(found.nodes.filter(inside(project.id)))}
          </div>
        ))}
        {loose.length ? (
          <div className="min-w-0">
            <p className="py-1 text-xs text-muted">{t("Paquetes")}</p>
            {list(loose)}
          </div>
        ) : null}
        {rest.map(({ kind, nodes }) => (
          <div key={kind} className="min-w-0">
            <p className="py-1 text-xs text-muted">{t(AROUND_LOOK[kind].many)}</p>
            {list(nodes)}
          </div>
        ))}
      </div>
    </section>
  );
}
