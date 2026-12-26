import { trailTo } from "@/domain/vault/desktop";
import { Command } from "cmdk";
import { FilePlus, FileText, Link2, Network, RotateCcw, Search, Users } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { exactPhraseFilter, findPassages, type Passage } from "@/domain/search-text";
import { extractTags } from "@/domain/vault/links";
import { useTableIndex } from "@/app/table-index";
import { useVault } from "@/app/vault/store";
import { usePermissions } from "@/app/permissions";
import { PERMISSION } from "@/domain/permissions";
import { t } from "@/app/i18n";
import { Marked, PassageLines } from "./SearchPhrase";
import { useContentSearch } from "./use-content-search";
import { useSearchElsewhere, useSearchPlaces } from "@/app/search-elsewhere";
import { TOGETHER } from "@/domain/federation/search";
import { ALL, HERE, PlaceTabs, ResultsElsewhere } from "./SearchElsewhere";
import { useGraphAvailable } from "@/app/graph";
import { useDesktopWindows } from "@/app/desktop-windows";
import { toggleGraphWindow } from "./window-label";

export function CommandPalette({
  onOpenNote,
  onInspect,
  holdGraph,
}: {
  onOpenNote: (id: string) => void;
  onInspect: (id: string) => void;
  holdGraph: boolean;
}) {
  const open = useVault((state) => state.palette);
  const setPalette = useVault((state) => state.setPalette);
  const documents = useVault((state) => state.documents);
  const portfolios = useVault((state) => state.portfolios);
  const setActive = useVault((state) => state.setActive);
  const createDocument = useVault((state) => state.createDocument);
  const graphOn = useGraphAvailable();
  const setMode = useVault((state) => state.setMode);
  const mode = useVault((state) => state.mode);
  const setDialog = useVault((state) => state.setDialog);
  const can = usePermissions();
  const selectedPortfolioId = useVault((state) => state.selectedPortfolioId);
  const activeId = useVault((state) => state.activeId);
  const tableText = useTableIndex((state) => state.text);
  const [query, setQuery] = useState("");
  const places = useSearchPlaces(open);
  const elsewhere = useSearchElsewhere();
  const { forget } = elsewhere;
  const [tab, setTab] = useState(HERE);
  // Another instance is asked when the person says so, and never while they type.
  const chosen =
    tab === ALL ? places.slice(0, TOGETHER) : places.filter((place) => place.id === tab);
  const here = tab === HERE || tab === ALL || !chosen.length;
  const { hits: indexed, unavailable } = useContentSearch(open && here ? query : "");

  // A tag picked in a note opens the search with it.
  useEffect(() => {
    const { tag, setTag: keepTag } = useVault.getState();
    setTab(HERE);
    forget();
    setQuery(open && tag ? `#${tag.replace(/^#/, "")}` : "");
    if (!open && tag) keepTag(null);
  }, [open, forget]);

  if (!open) return null;

  const tags = new Map<string, string>();
  for (const document of documents) {
    if (document.kind !== "markdown") continue;
    for (const tag of extractTags(document.content)) tags.set(tag.toLowerCase(), tag);
  }

  const close = () => setPalette(false);
  /** `passage`: the document opens at it; null, by its name alone. */
  const go = (id: string, passage: Passage | null = null) => {
    useVault.getState().setSearchPlace(passage && { docId: id, query, passage });
    if (holdGraph) onInspect(id);
    else {
      setActive(id);
      onOpenNote(id);
    }
    close();
  };
  /** Where a result lives: the personal root and each folder down to its own. */
  const portfolioName = (id: string | null) =>
    [t("Carpeta Personal"), ...trailTo(portfolios, id).map((step) => step.name)].join(" › ");
  const known = new Set(documents.map((document) => document.id));
  const localPassages = new Map(
    documents.flatMap((document) => {
      const found = findPassages(`${document.content}\n${tableText[document.id] ?? ""}`, query);
      return found.items.length > 0 ? [[document.id, found] as const] : [];
    }),
  );
  const beyond = indexed.filter(
    (hit) =>
      !hit.shareId && hit.passages.length > 0 && known.has(hit.id) && !localPassages.has(hit.id),
  );
  // Found in workspaces and in what others share: the server kept only what this person reads.
  const sharedHits = indexed.filter((hit) => hit.shareId);
  const openShared = (shareId: string, docId: string, passage: Passage | null = null) => {
    useVault.getState().setSearchPlace(passage && { docId, query, passage });
    useDesktopWindows.getState().open({ kind: "shared-doc", shareId, docId });
    close();
  };

  return (
    <div
      data-ui="overlay"
      className="fixed inset-0 z-40 flex items-start justify-center bg-inset/80 px-4 pt-24"
      onMouseDown={close}
    >
      <Command
        label={t("Paleta de comandos")}
        vimBindings={false}
        filter={exactPhraseFilter}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          if (!elsewhere.waits(chosen, query)) return;
          event.preventDefault();
          elsewhere.ask(chosen, query);
        }}
        data-ui="dialog"
        className="w-full max-w-lg overflow-hidden rounded-lg border border-line bg-surface shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-line px-3">
          <Search className="size-4 text-faint" />
          <Command.Input
            autoFocus
            placeholder={t("Buscar por título, contenido o comandos")}
            value={query}
            onValueChange={setQuery}
            className="h-12 w-full bg-transparent text-sm text-fg outline-none placeholder:text-faint"
          />
        </div>
        <PlaceTabs places={places} chosen={here && tab !== ALL ? HERE : tab} onChoose={setTab} />
        <Command.List className="max-h-80 overflow-y-auto p-2">
          {here && unavailable ? (
            <p className="px-3 py-2 text-xs text-muted">
              {t(
                "La búsqueda en el contenido de los archivos no está disponible: Grafeno no responde.",
              )}
            </p>
          ) : null}
          {tab === ALL ? (
            <Command.Empty className="px-3 py-2 text-xs text-muted">
              {t("Nada en esta instancia.")}
            </Command.Empty>
          ) : chosen.length ? null : (
            <Command.Empty className="px-3 py-8 text-center text-sm text-muted">
              {t("Sin resultados")}
            </Command.Empty>
          )}
          {here ? (
            <>
              {tab === ALL ? null : (
                <Command.Group heading={t("Acciones")}>
                  {can(PERMISSION.notesCreate) ? (
                    <Command.Item
                      value="crear nota nueva"
                      onSelect={() => {
                        const id = createDocument(selectedPortfolioId);
                        onOpenNote(id);
                        close();
                      }}
                    >
                      <Row
                        icon={<FilePlus className="size-4" />}
                        label={t("Nueva nota")}
                        hint="Ctrl N"
                      />
                    </Command.Item>
                  ) : null}
                  {can(PERMISSION.linksManage) ? (
                    <Command.Item
                      value="vincular documento a mano"
                      onSelect={() => {
                        if (!activeId) return;
                        setDialog({ type: "link", sourceId: activeId });
                        close();
                      }}
                    >
                      <Row icon={<Link2 className="size-4" />} label={t("Vincular")} />
                    </Command.Item>
                  ) : null}
                  {graphOn ? (
                    <Command.Item
                      value="abrir grafo"
                      onSelect={() => {
                        toggleGraphWindow();
                        close();
                      }}
                    >
                      <Row
                        icon={<Network className="size-4" />}
                        label={t("Mostrar u ocultar grafo")}
                        hint="Ctrl G"
                      />
                    </Command.Item>
                  ) : null}
                  {can(PERMISSION.notesEdit) ? (
                    <Command.Item
                      value="cambiar modo lectura edicion"
                      onSelect={() => {
                        setMode(mode === "read" ? "edit" : mode === "edit" ? "split" : "read");
                        close();
                      }}
                    >
                      <Row
                        icon={<Search className="size-4" />}
                        label={t("Cambiar modo de la nota")}
                        hint="Ctrl E"
                      />
                    </Command.Item>
                  ) : null}
                  {can(PERMISSION.notesCreate) && can(PERMISSION.notesDelete) ? (
                    <Command.Item
                      value="restaurar ejemplo"
                      onSelect={() => setDialog({ type: "reset" })}
                    >
                      <Row
                        icon={<RotateCcw className="size-4" />}
                        label={t("Restaurar notas de ejemplo")}
                      />
                    </Command.Item>
                  ) : null}
                </Command.Group>
              )}
              <Command.Group heading={tab === ALL ? t("Esta instancia") : t("Documentos")}>
                {documents.map((document) => {
                  const found = localPassages.get(document.id);
                  const around =
                    found?.items
                      .map((item) => `${item.before}${item.match}${item.after}`)
                      .join(" ") ?? "";
                  return (
                    <Command.Item
                      key={document.id}
                      value={`${document.title} ${portfolioName(document.portfolioId)} ${document.kind} ${tableText[document.id] ?? ""} ${around}`}
                      keywords={[
                        portfolioName(document.portfolioId),
                        document.kind,
                        tableText[document.id] ?? "",
                      ]}
                      onSelect={() => go(document.id, found?.items[0])}
                    >
                      <span className="flex flex-col px-2 py-1.5 text-sm">
                        <span className="flex h-8 items-center gap-2">
                          <span className="size-4" />
                          <span className="truncate">
                            <Marked text={document.title} query={query} />
                          </span>
                          <span className="ml-auto max-w-[50%] shrink-0 truncate text-xs text-faint">
                            {document.kind === "file"
                              ? t("archivo")
                              : portfolioName(document.portfolioId)}
                          </span>
                        </span>
                        {found ? (
                          <PassageLines
                            passages={found.items}
                            more={found.more}
                            moreLabel={t("y {n} coincidencias más", { n: found.more })}
                            onPick={(passage) => go(document.id, passage)}
                          />
                        ) : null}
                      </span>
                    </Command.Item>
                  );
                })}
              </Command.Group>
              {beyond.length > 0 ? (
                <Command.Group heading={t("En el contenido")}>
                  {beyond.map((hit) => (
                    <Command.Item
                      key={`content-${hit.id}`}
                      value={`${hit.title} ${hit.passages.map((item) => `${item.before}${item.match}${item.after}`).join(" ")}`}
                      onSelect={() => go(hit.id, hit.passages[0])}
                    >
                      <span className="flex flex-col px-2 py-1.5 text-sm">
                        <span className="flex h-8 items-center gap-2">
                          <FileText className="size-4 shrink-0 text-muted" />
                          <span className="truncate">
                            <Marked text={hit.title} query={query} />
                          </span>
                        </span>
                        <PassageLines
                          passages={hit.passages}
                          more={hit.more}
                          moreLabel={t("y {n} coincidencias más", { n: hit.more })}
                          onPick={(passage) => go(hit.id, passage)}
                        />
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}
              {sharedHits.length > 0 ? (
                <Command.Group heading={t("En espacios de trabajo y compartidos")}>
                  {sharedHits.map((hit) => (
                    <Command.Item
                      key={`shared-${hit.shareId}-${hit.id}`}
                      data-ui="search-shared-hit"
                      value={`${hit.title} ${hit.passages.map((item) => `${item.before}${item.match}${item.after}`).join(" ")} ${query}`}
                      onSelect={() => openShared(hit.shareId!, hit.id, hit.passages[0])}
                    >
                      <span className="flex flex-col px-2 py-1.5 text-sm">
                        <span className="flex h-8 items-center gap-2">
                          <Users className="size-4 shrink-0 text-muted" />
                          <span className="truncate">
                            <Marked text={hit.title} query={query} />
                          </span>
                        </span>
                        <PassageLines
                          passages={hit.passages}
                          more={hit.more}
                          moreLabel={t("y {n} coincidencias más", { n: hit.more })}
                          onPick={(passage) => openShared(hit.shareId!, hit.id, passage)}
                        />
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}
              {tab === ALL ? null : (
                <Command.Group heading={t("Etiquetas")}>
                  {[...tags.values()].map((tag) => (
                    <Command.Item
                      key={tag}
                      value={`etiqueta ${tag}`}
                      onSelect={() => setQuery(`#${tag.replace(/^#/, "")}`)}
                    >
                      <Row icon={<span className="text-xs text-accent">#</span>} label={tag} />
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
            </>
          ) : null}
          <ResultsElsewhere places={chosen} query={query} search={elsewhere} onOpen={close} />
        </Command.List>
      </Command>
    </div>
  );
}

function Row({ icon, label, hint }: { icon: ReactNode; label: ReactNode; hint?: string }) {
  return (
    <span className="flex h-11 items-center gap-2 px-2 text-sm">
      <span className="text-muted">{icon}</span>
      <span className="truncate">{label}</span>
      {hint ? <span className="ml-auto shrink-0 text-xs text-faint">{t(hint)}</span> : null}
    </span>
  );
}
