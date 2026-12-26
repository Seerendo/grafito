import { Command } from "cmdk";
import { Building2, ExternalLink, FileText, House, Layers } from "lucide-react";
import { t } from "@/app/i18n";
import type { Answer, SearchPlace, useSearchElsewhere } from "@/app/search-elsewhere";
import type { KeyboardEvent } from "react";
import { Marked, PassageLines } from "./SearchPhrase";

/** The search at other instances, in the search box: a tab for each one. */

export const HERE = "";
export const ALL = "*";

/** Enter on a button is for it: the box would search, or open what is chosen. */
const ownEnter = (event: KeyboardEvent) => {
  if (event.key === "Enter") event.stopPropagation();
};

export function PlaceTabs({
  places,
  chosen,
  onChoose,
}: {
  places: readonly SearchPlace[];
  chosen: string;
  onChoose: (id: string) => void;
}) {
  if (!places.length) return null;
  const tabs = [
    { id: HERE, name: t("Esta instancia"), Icon: House },
    ...places.map(({ id, name }) => ({ id, name, Icon: Building2 })),
    ...(places.length > 1 ? [{ id: ALL, name: t("Todas"), Icon: Layers }] : []),
  ];
  return (
    <div
      role="tablist"
      aria-label={t("Dónde buscar")}
      data-ui="search-places"
      onKeyDown={ownEnter}
      className="flex flex-wrap gap-1.5 border-b border-line px-3 py-2"
    >
      {tabs.map(({ id, name, Icon }) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={id === chosen}
          // The words keep the focus.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChoose(id)}
          className={`inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border px-3 text-xs pointer-coarse:min-h-11 ${
            id === chosen
              ? "border-accent bg-accent/15 text-fg"
              : "border-line text-muted hover:bg-elevated hover:text-fg"
          }`}
        >
          <Icon className="size-3.5 shrink-0" />
          <span className="truncate">{name}</span>
        </button>
      ))}
    </div>
  );
}

const SAID: Record<Exclude<Answer["state"], "done" | "asking">, string> = {
  unreached:
    "No se pudo preguntar desde este navegador. Puede que esa instancia no responda o que el navegador no la deje usar: si pide permiso para la red local, acéptalo y busca otra vez.",
  late: "No respondió a tiempo. Si el navegador pide permiso para la red local, acéptalo y busca otra vez.",
  refused: "Esa instancia no te deja buscar ahora. Entra en ella para ver por qué.",
  unavailable: "La búsqueda de esa instancia no está disponible ahora.",
  busy: "Demasiadas búsquedas. Espera un momento.",
  strange: "Respondió algo que no se entiende. Puede que haya que actualizar Grafito.",
};

/** The answers of these instances, each one in its part and with its name. */
export function ResultsElsewhere({
  places,
  query,
  search,
  onOpen,
}: {
  places: readonly SearchPlace[];
  query: string;
  search: ReturnType<typeof useSearchElsewhere>;
  onOpen: () => void;
}) {
  if (!places.length) return null;
  const go = (address: string) => {
    window.open(address, "_blank", "noopener");
    onOpen();
  };
  const names = places.map((place) => `«${place.name}»`).join(", ");
  return (
    <div data-ui="search-elsewhere">
      {search.waits(places, query) || query.trim().length < 2 ? (
        <div className="flex flex-col items-start gap-2 px-3 py-3">
          <p className="text-xs text-muted">
            {t("Lo que busques aquí lo recibe {0}.", { 0: names })}
          </p>
          <button
            type="button"
            disabled={query.trim().length < 2}
            onKeyDown={ownEnter}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => search.ask(places, query)}
            className="min-h-9 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg disabled:opacity-60 pointer-coarse:min-h-11"
          >
            {places.length > 1 ? t("Buscar en todas") : t("Buscar en {0}", { 0: names })}
          </button>
        </div>
      ) : null}
      {places.map((place) => {
        const answer = search.answerOf(place, query);
        if (!answer) return null;
        const line = "px-3 py-2 text-xs text-muted";
        return (
          <Command.Group
            key={place.id}
            forceMount
            heading={place.name}
            data-place={place.name}
            data-state={answer.state}
          >
            {answer.state === "asking" ? (
              <p className={line}>{t("Buscando…")}</p>
            ) : answer.state !== "done" ? (
              <div className={line}>
                <p role="status">{t(SAID[answer.state])}</p>
                <button
                  type="button"
                  onKeyDown={ownEnter}
                  onClick={() => go(place.url)}
                  className="mt-1 min-h-9 text-fg underline underline-offset-4"
                >
                  {t("Abrir {0}", { 0: place.name })}
                </button>
              </div>
            ) : (
              <>
                {answer.hits.length ? null : (
                  <p className={line}>{t("Sin resultados entre lo que puedes leer allí.")}</p>
                )}
                {answer.hits.map((hit) => {
                  const open = () =>
                    go(
                      `${place.url}/federation/open?${new URLSearchParams({
                        home: place.home,
                        share: hit.share,
                        doc: hit.doc,
                      })}`,
                    );
                  return (
                    <Command.Item
                      key={`${hit.share}-${hit.doc}`}
                      forceMount
                      value={`${place.id} ${hit.share} ${hit.doc}`}
                      onSelect={open}
                    >
                      <span className="flex flex-col px-2 py-1.5 text-sm">
                        <span className="flex h-8 items-center gap-2">
                          <FileText className="size-4 shrink-0 text-muted" />
                          <span className="truncate">
                            <Marked text={hit.title || t("Sin título")} query={query} />
                          </span>
                          <ExternalLink className="ml-auto size-3.5 shrink-0 text-faint" />
                        </span>
                        <PassageLines
                          passages={hit.passages}
                          more={hit.more}
                          moreLabel={t("y {n} coincidencias más", { n: hit.more })}
                          onPick={open}
                        />
                      </span>
                    </Command.Item>
                  );
                })}
                {answer.partial ? (
                  <p className={line}>{t("Puede faltar algo: no todo respondió a tiempo.")}</p>
                ) : null}
              </>
            )}
          </Command.Group>
        );
      })}
    </div>
  );
}
