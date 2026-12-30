import { ArrowUpRight, Bell, BellRing, Check, Network, RefreshCw, X } from "lucide-react";
import { useState } from "react";
import { revealDiscovery, showDiscovery, syncDiscovery, useDiscovery } from "@/app/discovery";
import { t } from "@/app/i18n";
import { categories, type Category, type Finding } from "@/domain/vault/discovery";
import type { TopicResult } from "@/domain/vault/topics";
import type { Passage } from "@/domain/search-text";
import type { Document } from "@/domain/vault/types";
import { topicReason, topicStatus } from "./use-topics";
import { SourceQuote } from "./PassageEvidence";
import { discoveryColors } from "./graph-paint";

const button =
  "inline-flex min-h-8 shrink-0 items-center justify-center gap-1 rounded-md px-2 text-xs hover:bg-elevated hover:text-fg disabled:opacity-50";
function categoryName(kind: Category) {
  switch (kind) {
    case "same":
      return t("Texto coincidente");
    case "version":
      return t("Posible versión");
    case "partial":
      return t("Coincidencia parcial");
    case "similar":
      return t("Contenido similar");
  }
}
function dot(kind: Category) {
  return (
    <span
      aria-hidden
      className="inline-block size-2 shrink-0 rounded-full"
      style={{ background: discoveryColors[kind] }}
    />
  );
}
export function FindingLabel({ finding }: { finding: Finding }) {
  const { kind, from, to, common, sampled, declared } = finding;
  return (
    <div data-ui="finding" data-kind={kind} className="space-y-1 text-xs leading-4 text-muted">
      <div className="flex items-center gap-1.5 font-medium text-fg">
        {dot(kind)}
        {categoryName(kind)}
      </div>
      {declared ? <div>{t("Derivación registrada")}</div> : null}
      {kind === "same" ? (
        <div>{t("El texto indexado coincide. Verifica los archivos con Buscar copias.")}</div>
      ) : null}
      {common !== undefined ? (
        <div>
          {t("{0} secuencias de cinco palabras en común · {1}% del origen y {2}% del otro texto.", {
            0: common,
            1: from!,
            2: to!,
          })}
        </div>
      ) : null}
      {finding.sample ? (
        <div className="line-clamp-2 italic [overflow-wrap:anywhere]">«{finding.sample}»</div>
      ) : null}
      {sampled ? <div>{t("Comparación de muestras del texto indexado.")}</div> : null}
    </div>
  );
}

export function ResearchButton() {
  const feed = useDiscovery();
  const active = feed.alerts[0];
  if (!active) return null;
  const label = t("Novedades de investigación");
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      data-ui="research-alerts"
      onClick={() => revealDiscovery(active.source)}
      className={button + " text-accent"}
    >
      <Network className="size-4" />
      <span className="font-semibold">
        {feed.alerts.length}
        {feed.more ? "+" : ""}
      </span>
    </button>
  );
}

export function WatchButton({ source }: { source: string }) {
  const feed = useDiscovery();
  const following = feed.watches.includes(source);
  const count = feed.alerts.filter((a) => a.source === source).length;
  return (
    <div className="mb-1 text-xs">
      <button
        type="button"
        data-ui="watch-research"
        className={button + " border border-line " + (following ? "text-accent" : "text-muted")}
        aria-pressed={following}
        disabled={feed.busy || !feed.owner}
        onClick={() => void syncDiscovery({ action: following ? "stop" : "follow", source })}
      >
        {following ? <BellRing className="size-3.5" /> : <Bell className="size-3.5" />}
        {following ? t("Dejar de seguir") : t("Seguir investigación")}
      </button>
      {count ? (
        <button
          type="button"
          className={button + " text-accent"}
          onClick={() => revealDiscovery(source)}
        >
          {t("Novedades")} · {count}
        </button>
      ) : null}
      {feed.failed ? (
        <p role="status" className="mt-1 text-muted">
          {t(
            "No se pudo actualizar el seguimiento. Revisa el índice y el límite de 12 investigaciones.",
          )}
        </p>
      ) : null}
    </div>
  );
}

export function DiscoveryPanel({
  active,
  byId,
  topics,
  visible,
  setVisible,
  select,
  open,
}: {
  active: string | null;
  byId: Map<string, Document>;
  topics: TopicResult | null;
  visible: Category[];
  setVisible: (value: Category[]) => void;
  select: (id: string) => void;
  open: (id: string, passage?: Passage) => void;
}) {
  const feed = useDiscovery();
  const [query, setQuery] = useState("");
  const doc = active ? byId.get(active) : undefined;
  const alerts = feed.alerts.filter((a) => byId.has(a.source) && byId.has(a.target));
  const watched = feed.watches.filter((id) => byId.has(id));
  const hits =
    topics?.matches.filter(
      (h) => h.finding && visible.includes(h.finding.kind) && byId.has(h.id),
    ) ?? [];
  const status = doc ? topicStatus(topics) : "";
  const choices: Document[] = [];
  if (query.trim())
    for (const d of byId.values()) {
      if (d.title.toLowerCase().includes(query.trim().toLowerCase())) choices.push(d);
      if (choices.length >= 6) break;
    }
  return (
    <aside
      data-ui="discovery-panel"
      className="max-h-[42%] overflow-y-auto border-b border-line bg-surface p-3 text-xs md:order-last md:max-h-none md:w-80 md:max-w-[48%] md:shrink-0 md:border-b-0 md:border-l"
    >
      <div className="mb-2 flex items-center gap-1.5">
        <Network className="size-4 text-accent" />
        <h3 className="flex-1 text-sm font-medium">{t("Descubrimientos")}</h3>
        <button
          type="button"
          aria-label={t("Actualizar avisos")}
          title={t("Actualizar avisos")}
          className={button}
          onClick={() => void syncDiscovery()}
        >
          <RefreshCw className="size-3.5" />
        </button>
        <button
          type="button"
          className={button}
          aria-label={t("Cerrar")}
          onClick={() => showDiscovery(false)}
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="mb-3 grid grid-cols-2 gap-1" aria-label={t("Tipos de coincidencia")}>
        {categories.map((kind) => (
          <button
            type="button"
            key={kind}
            data-ui="discovery-filter"
            data-kind={kind}
            aria-pressed={visible.includes(kind)}
            className={
              button +
              " justify-start gap-1.5 border border-line px-1 text-left aria-pressed:bg-elevated aria-[pressed=false]:opacity-50"
            }
            onClick={() =>
              setVisible(
                visible.includes(kind) ? visible.filter((k) => k !== kind) : [...visible, kind],
              )
            }
          >
            {dot(kind)}
            {categoryName(kind)}
          </button>
        ))}
      </div>
      {watched.length ? (
        <details className="mb-2">
          <summary className="cursor-pointer py-1 text-muted">
            {t("Investigaciones seguidas")} · {watched.length}
          </summary>
          {watched.map((id) => (
            <button
              type="button"
              key={id}
              className="block w-full truncate py-2 text-left hover:text-accent"
              onClick={() => select(id)}
            >
              {byId.get(id)?.title}
            </button>
          ))}
        </details>
      ) : null}
      {alerts.length ? (
        <div
          className="mb-2 max-h-44 overflow-y-auto rounded-lg border border-line bg-inset p-2"
          data-ui="graph-alerts"
        >
          <div className="mb-1 flex items-center gap-1 text-accent">
            <BellRing className="size-3.5" />
            {t("Novedades")} · {alerts.length}
            {feed.more ? "+" : ""}
          </div>
          {alerts.map((a) => (
            <div
              key={JSON.stringify([a.source, a.target])}
              className="flex items-center gap-1 border-t border-line py-1.5"
            >
              <button
                type="button"
                onClick={() => select(a.source)}
                className="min-w-0 flex-1 text-left hover:text-accent"
              >
                <span className="block truncate">
                  {byId.get(a.source)?.title} → {byId.get(a.target)?.title}
                </span>
                <span className="flex items-center gap-1 text-muted">
                  {dot(a.kind)}
                  {categoryName(a.kind)}
                </span>
              </button>
              <button
                type="button"
                aria-label={t("Abrir {0}", { 0: byId.get(a.target)!.title })}
                className={button}
                onClick={() => open(a.target)}
              >
                <ArrowUpRight className="size-4" />
              </button>
              <button
                type="button"
                data-ui="dismiss-discovery"
                aria-label={t("Marcar como leída")}
                title={t("Marcar como leída")}
                disabled={feed.busy}
                className={button}
                onClick={() =>
                  void syncDiscovery({ action: "dismiss", source: a.source, target: a.target })
                }
              >
                <Check className="size-4" />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        data-ui="discovery-search"
        className="mb-1 h-9 w-full rounded-md border border-line bg-inset px-2 text-fg"
        placeholder={t("Buscar nodo por título")}
        aria-label={t("Buscar nodo por título")}
      />
      {choices.map((d) => (
        <button
          data-ui="discovery-pick"
          type="button"
          key={d.id}
          className="block w-full truncate rounded px-2 py-1.5 text-left hover:bg-elevated"
          onClick={() => {
            setQuery("");
            select(d.id);
          }}
        >
          {d.title}
        </button>
      ))}
      {doc ? (
        <>
          <h4 className="my-2 font-serif text-lg leading-tight [overflow-wrap:anywhere]">
            {doc.title}
          </h4>
          <WatchButton source={doc.id} />
          {status ? (
            <p role="status" className="py-1 text-muted">
              {status}
            </p>
          ) : null}
          {topics?.state === "ok" && !hits.length ? (
            <p className="py-2 text-muted">{t("Sin coincidencias para los filtros activos.")}</p>
          ) : null}
          {hits.map((hit) => {
            const other = byId.get(hit.id)!;
            const pair = hit.pair;
            return (
              <section
                key={doc.id + "-" + hit.id}
                data-ui="discovery-item"
                className="mt-1 space-y-1.5 border-t border-line py-2"
              >
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title={t("Centrar en {0}", { 0: other.title })}
                    className="min-w-0 flex-1 truncate text-left text-sm font-semibold hover:text-accent"
                    onClick={() => select(hit.id)}
                  >
                    {other.title}
                  </button>
                  <button
                    type="button"
                    className={button}
                    aria-label={t("Abrir {0}", { 0: other.title })}
                    onClick={() => open(other.id, pair?.to.quote)}
                  >
                    <ArrowUpRight className="size-4" />
                  </button>
                </div>
                <FindingLabel finding={hit.finding!} />
                {hit.finding?.kind === "similar" ? (
                  <p className="text-muted">
                    {hit.semantic
                      ? t("Similitud semántica local")
                      : topicReason(hit.indirect, hit.terms)}
                  </p>
                ) : null}
                {pair ? (
                  <details>
                    <summary className="cursor-pointer py-1.5 text-accent">
                      {t("Comparar fragmentos")}
                    </summary>
                    {[
                      { d: doc, quote: pair.from.quote },
                      { d: other, quote: pair.to.quote },
                    ].map(({ d, quote }) => (
                      <button
                        type="button"
                        key={d.id}
                        aria-label={t("Abrir fragmento de {0}", { 0: d.title })}
                        className="my-1 block w-full rounded-md border border-line bg-inset p-2 text-left hover:border-accent"
                        onClick={() => open(d.id, quote)}
                      >
                        <span className="block truncate font-semibold">{d.title} ↗</span>
                        <SourceQuote passage={quote} />
                      </button>
                    ))}
                  </details>
                ) : null}
              </section>
            );
          })}
        </>
      ) : (
        <p className="mt-3 text-muted">
          {t("Selecciona un documento personal para explorar sus coincidencias.")}
        </p>
      )}
    </aside>
  );
}
