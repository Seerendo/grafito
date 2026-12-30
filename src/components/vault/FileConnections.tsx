import { PERMISSION } from "@/domain/permissions";
import { useCan } from "@/app/permissions";
import { FindingLabel, WatchButton } from "./DiscoveryPanel";
import { revealDiscovery } from "@/app/discovery";
import { discoveryColors } from "./graph-paint";
import { ArrowLeft, ArrowUpRight, ChevronLeft, ChevronRight, Network } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { Passage } from "@/domain/search-text";
import type { PassageAnchor } from "@/domain/vault/topics";
import { PassageEvidence, SourceQuote, type Step } from "./PassageEvidence";
import { topicReason, topicStatus, useTopics } from "./use-topics";
import { useIncomingLinks, vaultVersion } from "@/app/graph";
import { t } from "@/app/i18n";
import { useVault } from "@/app/vault/store";
import {
  branchesFor,
  connectionIndex,
  connectionsFor,
  crossLinks,
  type Connection,
} from "@/domain/vault/file-connections";

const PAGE = 6;
const direct = (node: Connection) =>
  node.reason === "in" || node.reason === "out" || node.reason === "both";

function reason(node: Connection) {
  switch (node.reason) {
    case "out":
      return t("El archivo central lo enlaza");
    case "in":
      return t("Enlaza al archivo central");
    case "both":
      return t("Vínculos en ambos sentidos");
    case "semantic":
      return t("Similitud semántica local");
    case "context":
    case "content":
      return topicReason(node.reason === "context", node.terms);
    case "neighbors":
      return t("Sugerencia por vínculos en común");
    case "name":
      return t("Nombre en común · {0}", { 0: node.terms.join(", ") });
  }
}

/** Equal spacing with two opposed neighbours on the vertical axis of a narrow details pane. */
function positions(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const angle = (2 * Math.PI * i) / count;
    return { x: 50 + 35 * Math.sin(angle), y: 50 - 38 * Math.cos(angle) };
  });
}

const small =
  "inline-flex min-h-8 items-center justify-center gap-1 rounded-md px-2 text-xs hover:bg-elevated hover:text-fg disabled:opacity-40";

/** Mounted only for a personal file while Grafeno and the graph permission are available. */
export function FileConnections({
  id,
  onOpen,
}: {
  id: string;
  onOpen: (id: string, passage?: Passage) => void;
}) {
  const documents = useVault((state) => state.documents);
  const portfolios = useVault((state) => state.portfolios);
  const index = useMemo(() => connectionIndex(documents), [documents]);
  const version = useMemo(() => vaultVersion(documents, portfolios), [documents, portfolios]);
  const [zoom, setZoom] = useState(100);
  const [tree, setTree] = useState(false);
  const [trail, setTrail] = useState<Step[]>([]);
  const start = useRef<HTMLElement>(null);
  const [comparing, setCompare] = useState(false);
  const discovers = useCan(PERMISSION.discoveryUse);
  const compare = comparing && discovers;
  const [suggest, setSuggest] = useState(true);
  const [page, setPage] = useState(0);
  const step = trail.at(-1);
  const active = step?.id ?? id;
  const focus = index.byId.get(active) ?? index.byId.get(id);
  const graph = useIncomingLinks(focus ? { id: focus.id } : null, {}, version, !!focus);
  const anchor = suggest && compare && step?.id === focus?.id ? step?.anchor : undefined;
  const topics = useTopics(suggest && compare && focus ? { source: focus.id, anchor } : null);
  if (!focus) return null;
  const message =
    anchor && topics?.state === "absent"
      ? t("Este fragmento ya no está disponible.")
      : suggest && compare
        ? topicStatus(topics)
        : "";
  const evidence = new Map(topics?.matches.filter((hit) => hit.pair).map((hit) => [hit.id, hit]));

  const findings = new Map(topics?.matches.filter((h) => h.finding).map((h) => [h.id, h.finding!]));
  const related = connectionsFor(index, focus.id, graph, suggest, topics?.matches);
  const all = anchor ? related.filter((node) => evidence.has(node.id)) : related;
  const pages = Math.ceil(all.length / PAGE);
  const current = Math.min(page, Math.max(0, pages - 1));
  const nodes = all.slice(current * PAGE, (current + 1) * PAGE);
  const points = positions(nodes.length);
  const lines = crossLinks(index, nodes);
  const groups = tree ? branchesFor(index, focus.id, nodes) : [];
  const visit = (other: string, anchor?: PassageAnchor) => {
    setTrail((previous) => [...previous.slice(-29), { id: other, anchor }]);
    start.current?.scrollIntoView({ block: "start" });
    setPage(0);
  };
  const reset = () => {
    setTrail([]);
    setPage(0);
  };
  const open = t("Abrir {0}", { 0: focus.title });

  return (
    <section
      ref={start}
      data-ui="file-connections"
      aria-label={t("Red de relaciones")}
      className="min-w-0 text-sm text-fg"
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Network className="size-4 text-accent" />
          {t("Red de relaciones")}
        </span>
        {trail.length > 0 ? (
          <button
            type="button"
            className={small}
            onClick={() => {
              setTrail((previous) => previous.slice(0, -1));
              setPage(0);
            }}
          >
            <ArrowLeft className="size-3.5" />
            {t("Atrás")}
          </button>
        ) : null}
      </div>
      {trail.length > 0 ? (
        <nav
          className="mb-2 flex flex-wrap items-center gap-1 text-xs text-muted"
          aria-label={t("Ruta de exploración")}
        >
          <button type="button" onClick={reset} className="max-w-32 truncate underline">
            {index.byId.get(id)?.title}
          </button>
          {trail.length > 4 ? <span>…</span> : null}
          {trail.slice(-4, -1).map((key, i) => (
            <button
              type="button"
              key={i}
              className="max-w-28 truncate underline"
              onClick={() => {
                setTrail(trail.slice(0, Math.max(0, trail.length - 4) + i + 1));
                setPage(0);
              }}
            >
              › {index.byId.get(key.id)?.title}
            </button>
          ))}
        </nav>
      ) : null}
      <div className="flex items-center gap-2 py-1">
        <strong aria-live="polite" className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          {focus.title}
        </strong>
        <button
          type="button"
          title={open}
          aria-label={open}
          className={small}
          onClick={() => onOpen(focus.id, topics?.focus)}
        >
          {t("Abrir")}
          <ArrowUpRight className="size-3.5" />
        </button>
      </div>
      <label className="mb-2 flex min-h-7 items-center gap-2 text-xs text-muted">
        <input
          type="checkbox"
          checked={suggest}
          onChange={(event) => {
            setSuggest(event.target.checked);
            setPage(0);
          }}
        />
        {t("Incluir sugerencias")}
      </label>
      {suggest && discovers ? (
        <label className="mb-2 flex min-h-7 items-center gap-2 text-xs text-muted">
          <input
            type="checkbox"
            data-ui="compare-content"
            checked={compare}
            onChange={(event) => {
              setCompare(event.target.checked);
              setPage(0);
            }}
          />
          {t("Comparar contenido")}
        </label>
      ) : null}
      {suggest && compare && !anchor ? (
        <div className="mb-1 flex flex-wrap items-start gap-1">
          <WatchButton source={focus.id} />
          <button
            type="button"
            className={small + " text-accent"}
            data-ui="reveal-discovery"
            onClick={() => {
              useVault.getState().setPalette(false);
              revealDiscovery(focus.id);
            }}
          >
            {t("Ver en el grafo")}
          </button>
        </div>
      ) : null}
      {anchor ? (
        <div
          data-ui="connection-focus"
          className="mb-2 rounded-md border border-accent/40 bg-accent/5 p-2"
        >
          <div className="mb-1 text-xs font-semibold text-accent">
            {t("Fragmento seleccionado")}
          </div>
          {topics?.focus ? <SourceQuote passage={topics.focus} /> : null}
          <button
            type="button"
            className={small + " mt-1 text-accent"}
            onClick={() => visit(focus.id)}
          >
            {t("Comparar todo el documento")}
          </button>
        </div>
      ) : null}
      {message ? (
        <p role="status" className="mb-2 text-xs text-muted">
          {message}
        </p>
      ) : null}
      {nodes.length ? (
        <>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
            <button
              type="button"
              data-ui="connection-depth"
              aria-pressed={tree}
              onClick={() => setTree(!tree)}
              className={small + " border " + (tree ? "border-accent text-accent" : "border-line")}
            >
              {t("Dos niveles")}
            </button>
            <div className="flex items-center rounded-md border border-line">
              <button
                type="button"
                className={small}
                aria-label={t("Alejar la red")}
                disabled={zoom <= 100}
                onClick={() => setZoom(zoom - 25)}
              >
                −
              </button>
              <button
                type="button"
                className={small}
                aria-label={t("Restablecer escala")}
                onClick={() => setZoom(100)}
              >
                {zoom}%
              </button>
              <button
                type="button"
                className={small}
                aria-label={t("Acercar la red")}
                disabled={zoom >= 200}
                onClick={() => setZoom(zoom + 25)}
              >
                +
              </button>
            </div>
          </div>
          <div
            className="max-h-96 overflow-auto rounded-lg border border-line bg-inset"
            key={focus.id + String(tree) + current}
          >
            {tree ? (
              <div
                data-ui="connection-tree"
                className="p-3 text-xs"
                style={{ width: zoom + "%", fontSize: zoom * 0.12 + "px" }}
              >
                <button
                  type="button"
                  onClick={() => onOpen(focus.id, topics?.focus)}
                  className="max-w-full truncate rounded-md bg-accent px-3 py-2 font-semibold text-accent-fg"
                >
                  {focus.title}
                </button>
                {groups.map((group) => (
                  <div key={group.topic} className="ml-2 border-l border-line pl-3 pt-3">
                    <h4 className="mb-1 font-semibold text-muted">
                      {group.topic || t("Otros vínculos")}
                    </h4>
                    {group.items.map(({ node, children, more }) => (
                      <div key={node.id} className="relative mb-2">
                        <button
                          type="button"
                          title={reason(node)}
                          onClick={() => visit(node.id)}
                          className={`max-w-full truncate rounded-md border bg-surface px-2 py-1.5 hover:text-accent ${direct(node) ? "border-accent" : "border-dashed border-muted"}`}
                        >
                          {index.byId.get(node.id)?.title}
                        </button>
                        {children.length ? (
                          <ul className="ml-3 border-l border-line">
                            {children.map((child) => (
                              <li key={child.id} className="flex items-center">
                                <span className="w-3 shrink-0 border-t border-line" />
                                <button
                                  type="button"
                                  data-ui="connection-child"
                                  onClick={() => visit(child.id)}
                                  className="flex min-w-0 items-center gap-1 truncate px-1 py-1.5 hover:text-accent"
                                >
                                  <span aria-hidden="true" className="text-accent">
                                    {child.reason === "both"
                                      ? "↔"
                                      : child.reason === "in"
                                        ? "←"
                                        : "→"}
                                  </span>
                                  <span className="truncate">
                                    {index.byId.get(child.id)?.title}
                                  </span>
                                </button>
                              </li>
                            ))}
                            {more ? (
                              <li>
                                <button
                                  type="button"
                                  className={small}
                                  onClick={() => visit(node.id)}
                                >
                                  {t("Ver {0} más", { 0: String(more) })}
                                </button>
                              </li>
                            ) : null}
                          </ul>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              <div
                className="relative"
                style={{
                  width: zoom + "%",
                  height: zoom * 2.56 + "px",
                  fontSize: zoom * 0.12 + "px",
                }}
              >
                <svg
                  aria-hidden="true"
                  className="absolute inset-0 size-full"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                >
                  <ellipse
                    cx="50"
                    cy="50"
                    rx="35"
                    ry="38"
                    fill="none"
                    stroke="currentColor"
                    className="text-line"
                    strokeWidth="1"
                    vectorEffect="non-scaling-stroke"
                  />
                  {lines.map(([a, b]) => (
                    <line
                      key={`${a}-${b}`}
                      x1={points[a]!.x}
                      y1={points[a]!.y}
                      x2={points[b]!.x}
                      y2={points[b]!.y}
                      stroke="currentColor"
                      className="text-muted"
                      opacity=".65"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                  {nodes.map((node, i) => (
                    <line
                      key={node.id}
                      x1="50"
                      y1="50"
                      x2={points[i]!.x}
                      y2={points[i]!.y}
                      stroke="currentColor"
                      style={
                        !direct(node) && findings.has(node.id)
                          ? { color: discoveryColors[findings.get(node.id)!.kind] }
                          : undefined
                      }
                      strokeWidth="1.7"
                      className={
                        direct(node) || evidence.has(node.id) ? "text-accent" : "text-muted"
                      }
                      vectorEffect="non-scaling-stroke"
                      strokeDasharray={direct(node) ? undefined : "4 4"}
                    />
                  ))}
                </svg>
                <button
                  type="button"
                  onClick={() => onOpen(focus.id, topics?.focus)}
                  aria-label={open}
                  title={open}
                  className="absolute top-1/2 left-1/2 h-[17%] w-[31%] -translate-x-1/2 -translate-y-1/2 truncate rounded-lg bg-accent px-1 font-semibold text-accent-fg shadow-sm"
                >
                  {topics?.focus?.page ? (
                    <span className="block text-[10px] font-semibold">
                      {t("Pág. {n}", { n: topics.focus.page })}
                    </span>
                  ) : null}
                  {focus.title}
                </button>
                {nodes.map((node, i) => {
                  const title = index.byId.get(node.id)!.title;
                  const label = t("Centrar en {0}", { 0: title });
                  const sheet = evidence.get(node.id)?.pair?.to.quote.page;
                  return (
                    <button
                      key={node.id}
                      type="button"
                      aria-label={label}
                      title={`${title} · ${reason(node)}`}
                      data-ui="connection-node"
                      onClick={() => visit(node.id)}
                      className={`absolute h-[17%] w-[27%] -translate-x-1/2 -translate-y-1/2 rounded-md border bg-surface px-1 shadow-sm hover:bg-elevated ${direct(node) ? "border-accent" : "border-dashed border-muted"}`}
                      style={{ left: `${points[i]!.x}%`, top: `${points[i]!.y}%` }}
                    >
                      <span className="block truncate text-[10px] font-semibold text-muted">
                        {i + 1}
                        {sheet ? " · " + t("Pág. {n}", { n: sheet }) : null}
                      </span>
                      <span className="block truncate">{title}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="my-2 flex flex-wrap items-center gap-3 text-xs text-muted">
            {nodes.some(direct) || lines.length > 0 ? (
              <span className="flex items-center gap-1">
                <span className="w-4 border-t-2 border-accent" />
                {t("Vínculos")}
              </span>
            ) : null}
            {nodes.some((node) => !direct(node) && evidence.has(node.id)) ? (
              <span className="flex items-center gap-1">
                <span className="w-4 border-t-2 border-dashed border-accent" />
                {t("Fragmentos relacionados")}
              </span>
            ) : null}
            {suggest && nodes.some((node) => !direct(node) && !evidence.has(node.id)) ? (
              <span className="flex items-center gap-1">
                <span className="w-4 border-t-2 border-dashed border-muted" />
                {t("Sugerencias")}
              </span>
            ) : null}
          </div>
          <ol className="divide-y divide-line">
            {nodes.map((node, i) => {
              const title = index.byId.get(node.id)!.title;
              const hit = evidence.get(node.id);
              return (
                <li key={focus.id + "-" + node.id} className="min-w-0">
                  <div className="flex min-w-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => visit(node.id)}
                      title={t("Centrar en {0}", { 0: title })}
                      className="flex min-w-0 flex-1 items-start gap-2 rounded-md p-1.5 text-left hover:bg-elevated"
                    >
                      <span className="text-xs text-muted">{i + 1}</span>
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        <span className="line-clamp-2">{title}</span>
                        <span className="block text-xs text-muted">{reason(node)}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      title={t("Abrir {0}", { 0: title })}
                      aria-label={t("Abrir {0}", { 0: title })}
                      className={small}
                      onClick={() => onOpen(node.id)}
                    >
                      <ArrowUpRight className="size-4" />
                    </button>
                  </div>
                  {findings.has(node.id) ? (
                    <div className="mb-1 ml-5">
                      <FindingLabel finding={findings.get(node.id)!} />
                    </div>
                  ) : null}
                  {hit?.pair ? (
                    <PassageEvidence
                      from={focus}
                      to={{ id: node.id, title }}
                      pair={hit.pair}
                      pinned={!!anchor}
                      semantic={!!hit.semantic}
                      onOpen={onOpen}
                      visit={visit}
                    />
                  ) : null}
                </li>
              );
            })}
          </ol>
          {pages > 1 ? (
            <div className="flex items-center justify-between gap-1 text-xs text-muted">
              <button
                type="button"
                aria-label={t("Anterior")}
                className={small}
                disabled={!current}
                onClick={() => setPage(current - 1)}
              >
                <ChevronLeft className="size-4" />
              </button>
              <span>
                {current + 1} / {pages}
              </span>
              <button
                type="button"
                aria-label={t("Siguiente")}
                className={small}
                disabled={current + 1 === pages}
                onClick={() => setPage(current + 1)}
              >
                <ChevronRight className="size-4" />
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <p className="py-3 text-xs text-muted">
          {anchor
            ? topics?.state === "ok"
              ? t("Sin coincidencias para este fragmento.")
              : null
            : graph
              ? t("Sin vínculos.")
              : t("Consultando vínculos…")}
        </p>
      )}
    </section>
  );
}
