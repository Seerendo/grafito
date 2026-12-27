import { ArrowUpRight, ChevronDown, Network, Quote } from "lucide-react";
import { t } from "@/app/i18n";
import type { Passage } from "@/domain/search-text";
import type { PassageAnchor, PassagePair } from "@/domain/vault/topics";

export type Step = { id: string; anchor?: PassageAnchor };

export function SourceQuote({ passage }: { passage: Passage }) {
  return (
    <blockquote className="text-xs leading-5 [overflow-wrap:anywhere]">
      {passage.page ? (
        <span className="mr-1.5 font-semibold text-accent">
          {t("Pág. {n}", { n: passage.page })}
          {passage.ocr ? " · OCR" : ""}
        </span>
      ) : null}
      {passage.before}
      <mark className="rounded-sm bg-accent/15 font-medium text-fg">{passage.match}</mark>
      {passage.after}
    </blockquote>
  );
}

/** Keep both citations attached to the edge, including on the narrow details pane. */
export function PassageEvidence({
  from,
  to,
  pair,
  semantic,
  onOpen,
  visit,
  pinned,
}: {
  from: { id: string; title: string };
  to: { id: string; title: string };
  pair: PassagePair;
  semantic: boolean;
  pinned: boolean;
  onOpen: (id: string, passage: Passage) => void;
  visit: (id: string, anchor: PassageAnchor) => void;
}) {
  const parts = [
    { doc: from, ...pair.from },
    { doc: to, ...pair.to },
  ];
  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: "nearest" });
      }}
      data-ui="passage-pair"
      className="@container group mb-2 ml-1 text-xs"
    >
      <summary className="flex min-h-8 cursor-pointer list-none flex-wrap items-center gap-1.5 rounded-md px-1.5 text-accent hover:bg-elevated">
        <Quote className="size-3.5" aria-hidden />
        {t("Comparar fragmentos")}
        {pair.from.quote.page && pair.to.quote.page ? (
          <span className="text-muted">
            {t("Pág. {n}", { n: pair.from.quote.page })} ↔{" "}
            {t("Pág. {n}", { n: pair.to.quote.page })}
          </span>
        ) : null}
        <ChevronDown className="ml-auto size-3.5 group-open:rotate-180" aria-hidden />
      </summary>
      {semantic ? (
        <p className="mb-1 px-1.5 leading-5 text-muted">
          {t("El modelo local sugiere una relación por el significado de estos fragmentos.")}
        </p>
      ) : null}
      <div className="grid gap-2 @lg:grid-cols-2">
        {parts.map(({ doc, quote, anchor }, i) => (
          <div
            key={doc.id}
            data-ui={i === 0 ? "pair-source" : "pair-target"}
            className="flex min-w-0 flex-col gap-2 rounded-lg border border-line bg-inset p-2.5"
          >
            <div className="truncate font-semibold" title={doc.title}>
              {doc.title}
            </div>
            <SourceQuote passage={quote} />
            <div className="mt-auto flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-ui="open-passage"
                className="inline-flex min-h-8 items-center gap-1 rounded-md border border-line bg-surface px-2 font-medium hover:text-accent"
                aria-label={t("Abrir fragmento de {0}", { 0: doc.title })}
                onClick={() => onOpen(doc.id, quote)}
              >
                {t("Abrir")}
                <ArrowUpRight className="size-3.5" />
              </button>
              {i === 0 && pinned ? null : (
                <button
                  type="button"
                  data-ui="follow-passage"
                  className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-accent hover:bg-elevated"
                  title={t("Explorar desde este fragmento")}
                  onClick={() => visit(doc.id, anchor)}
                >
                  <Network className="size-3.5" />
                  {t("Seguir fragmento")}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}
