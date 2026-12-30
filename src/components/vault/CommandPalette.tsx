import { SmartSpaces } from "./SmartSpaces";
import { Modal } from "@/components/ui/Modal";
import { QuickPreview } from "./QuickPreview";
import { FileConnections } from "./FileConnections";
import { Command } from "cmdk";
import { Eye, FilePlus, FileText, Link2, Network, RotateCcw, Search, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { exactPhraseFilter, type Passage } from "@/domain/search-text";
import { withExtension } from "@/domain/vault/quick-search";
import { topicReason, topicStatus } from "./use-topics";
import { useLocalSearch } from "./use-local-search";
import { useTableIndex } from "@/app/table-index";
import { useVault } from "@/app/vault/store";
import { useCanLink } from "@/app/manual-links";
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

const PAGE_SIZE = 40;

// Local matches have already been ranked. cmdk still handles the built-in commands.
function paletteFilter(value: string, query: string, keywords?: string[]) {
  return value.startsWith("vault-result:") ? 1 : exactPhraseFilter(value, query, keywords);
}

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
  const canLink = useCanLink();
  const selectedPortfolioId = useVault((state) => state.selectedPortfolioId);
  const activeId = useVault((state) => state.activeId);
  const tableText = useTableIndex((state) => state.text);
  const [preview, setPreview] = useState<string | null>(null);
  const closePreview = useCallback(() => setPreview(null), []);
  const [network, setNetwork] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const owner = useVault((state) => state.owner);
  const [spaces, setSpaces] = useState(false);
  const [space, setSpace] = useState<{ id: string; name: string } | null>(null);
  const [query, setQuery] = useState("");
  const places = useSearchPlaces(open);
  const elsewhere = useSearchElsewhere();
  const { forget } = elsewhere;
  const [tab, setTab] = useState(HERE);
  // Another instance is asked when the person says so, and never while they type.
  const chosen =
    tab === ALL ? places.slice(0, TOGETHER) : places.filter((place) => place.id === tab);
  const here = tab === HERE || tab === ALL || !chosen.length;
  const discovers = can(PERMISSION.notesRead) && can(PERMISSION.discoveryUse);
  const [topicMode, setTopicMode] = useState(false);
  const byTopic = topicMode && tab === HERE && discovers;
  const [limit, setLimit] = useState(PAGE_SIZE);
  const local = useLocalSearch(
    documents,
    portfolios,
    t("Carpeta Personal"),
    tableText,
    open && here ? query : null,
    limit,
    byTopic,
    !!space,
  );
  const { hits: indexed, unavailable } = useContentSearch(
    open && here && !local.metadataOnly ? local.phrase : "",
    local.scope,
  );
  const changeQuery = (value: string) => {
    setLimit(PAGE_SIZE);
    setSpace(null);
    setQuery(value);
  };

  // A tag picked in a note opens the search with it.
  useEffect(() => {
    const { tag, setTag: keepTag } = useVault.getState();
    setSpace(null);
    setSpaces(false);
    setTab(HERE);
    setTopicMode(false);
    setNetwork(null);
    setPreview(null);
    setLimit(PAGE_SIZE);
    forget();
    setQuery(open && tag ? `#${tag.replace(/^#/, "")}` : "");
    if (!open && tag) keepTag(null);
  }, [open, forget, owner]);

  if (!open) return null;
  if (spaces && tab === HERE && discovers)
    return (
      <SmartSpaces
        key={owner}
        query={query}
        topic={byTopic}
        close={() => setSpaces(false)}
        removed={(id) => setSpace((active) => (active?.id === id ? null : active))}
        open={(rule) => {
          setLimit(PAGE_SIZE);
          setTopicMode(rule.topic);
          setQuery(rule.query);
          setSpace({ id: rule.id, name: rule.name });
          setSpaces(false);
        }}
      />
    );

  const close = () => setPalette(false);
  /** `passage`: the document opens at it; null, by its name alone. */
  const go = (id: string, passage: Passage | null = null) => {
    useVault
      .getState()
      .setSearchPlace(
        passage && { docId: id, query: byTopic || network ? passage.match : local.phrase, passage },
      );
    if (holdGraph) onInspect(id);
    else {
      setActive(id);
      onOpenNote(id);
    }
    close();
  };
  const { index, matches, names } = local;
  if (preview && index?.byId.has(preview) && can(PERMISSION.notesRead)) {
    return <QuickPreview id={preview} onClose={closePreview} />;
  }
  const showNetwork = graphOn && can(PERMISSION.notesRead);
  if (showNetwork && network && index?.byId.has(network)) {
    const back = () => setNetwork(null);
    return (
      <Modal wide title={t("Explorar relaciones")} onClose={close}>
        <button
          type="button"
          autoFocus
          className="mb-3 min-h-9 text-sm text-accent hover:underline"
          onClick={back}
        >
          {t("Volver a los resultados")}
        </button>
        <FileConnections key={network} id={network} onOpen={go} />
      </Modal>
    );
  }
  const tools = (id: string, title: string) => {
    if (!can(PERMISSION.notesRead)) return null;
    const look = t("Vista previa de {0}", { 0: title });
    const links = t("Ver relaciones de {0}", { 0: title });
    const style =
      "inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-fg";
    return (
      <span className="ml-auto inline-flex shrink-0" onKeyDown={(event) => event.stopPropagation()}>
        <button
          type="button"
          aria-label={look}
          title={look}
          data-ui="search-preview"
          className={style}
          onClick={(event) => {
            event.stopPropagation();
            setPreview(id);
          }}
        >
          <Eye className="size-4" />
        </button>
        {showNetwork ? (
          <button
            type="button"
            aria-label={links}
            title={links}
            data-ui="search-connections"
            className={style}
            onClick={(event) => {
              event.stopPropagation();
              setNetwork(id);
            }}
          >
            <Network className="size-4" />
          </button>
        ) : null}
      </span>
    );
  };
  const topicMessage = byTopic
    ? local.validTopic
      ? topicStatus(local.result)
      : t("Introduce un tema de 3 a 160 caracteres.")
    : "";
  const ids = new Set(names?.ids);
  for (const id of matches?.passages.keys() ?? []) ids.add(id);
  const server = new Map(
    indexed
      .filter((hit) => !hit.shareId && hit.passages.length && local.accepts?.(hit.id))
      .map((hit) => [hit.id, hit]),
  );
  const beyond = [...server.values()].filter((hit) => !ids.has(hit.id));
  // Found in workspaces and in what others share: the server kept only what this person reads.
  const sharedHits = local.scope ? [] : indexed.filter((hit) => hit.shareId);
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
        filter={paletteFilter}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          if (!elsewhere.waits(chosen, query)) return;
          event.preventDefault();
          elsewhere.ask(chosen, query);
        }}
        data-ui="dialog"
        className="w-full max-w-xl overflow-hidden rounded-lg border border-line bg-surface shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-line px-3">
          <Search className="size-4 text-faint" />
          <Command.Input
            ref={input}
            autoFocus
            placeholder={
              byTopic
                ? t("Buscar temas en la bóveda personal")
                : t("Buscar por título, contenido o comandos")
            }
            value={query}
            onValueChange={changeQuery}
            className="h-12 w-full bg-transparent text-sm text-fg outline-none placeholder:text-faint"
          />
        </div>
        <PlaceTabs
          places={places}
          chosen={here && tab !== ALL ? HERE : tab}
          onChoose={(value) => {
            setSpace(null);
            setTab(value);
          }}
        />
        {index ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-xs text-muted">
            <select
              data-ui="search-extension"
              aria-label={t("Extensiones")}
              value={local.formats}
              onKeyDown={(event) => event.stopPropagation()}
              onChange={(event) => {
                changeQuery(withExtension(query, event.target.value));
                input.current?.focus();
              }}
              className="h-8 max-w-full rounded-md border border-line bg-surface px-2 text-fg"
            >
              <option value="">{t("Todas las extensiones")}</option>
              {local.formats && !index.extensions.has(local.formats) ? (
                <option value={local.formats}>{local.formats}</option>
              ) : null}
              {index.formats.map((ext) => (
                <option key={ext} value={ext}>
                  .{ext} ({index.extensions.get(ext)?.length})
                </option>
              ))}
            </select>
            {tab === HERE && discovers ? (
              <button
                type="button"
                data-ui="search-topic"
                aria-pressed={byTopic}
                onKeyDown={(event) => event.stopPropagation()}
                onClick={() => {
                  setSpace(null);
                  setTopicMode(!byTopic);
                  setLimit(PAGE_SIZE);
                  input.current?.focus();
                }}
                className={`h-8 rounded-md border px-2 ${byTopic ? "border-accent bg-accent/15 text-fg" : "border-line hover:bg-elevated"}`}
              >
                {t("Por tema")}
              </button>
            ) : null}
            {tab === HERE && discovers ? (
              <button
                type="button"
                data-ui="open-spaces"
                className="h-8 max-w-48 truncate rounded-md border border-line px-2 hover:bg-elevated"
                aria-label={t("Espacios inteligentes")}
                onClick={() => setSpaces(true)}
              >
                {space ? "★ " + space.name : t("Espacios inteligentes")}
              </button>
            ) : null}
            <code className="rounded bg-elevated px-1">ext:pdf,docx</code>
            <code className="rounded bg-elevated px-1">in:"Salud pública"</code>
          </div>
        ) : null}
        <Command.List className="max-h-[min(55dvh,28rem)] overflow-y-auto p-2">
          {here && unavailable ? (
            <p className="px-3 py-2 text-xs text-muted">
              {t(
                "La búsqueda en el contenido de los archivos no está disponible: Grafeno no responde.",
              )}
            </p>
          ) : null}
          {topicMessage ? (
            <p role="status" className="px-3 py-2 text-xs text-muted">
              {topicMessage}
            </p>
          ) : null}
          {local.building ? (
            <p role="status" className="p-2 text-xs text-muted">
              {t("Preparando el índice de archivos…")}
            </p>
          ) : byTopic &&
            (!local.validTopic || local.result?.state !== "ok") ? null : local.pending ? (
            <p role="status" className="px-3 py-1 text-xs text-muted">
              {t("Buscando en el contenido…")}
            </p>
          ) : tab === ALL ? (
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
              {byTopic || space || tab === ALL ? null : (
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
                  {canLink ? (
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
                {[...ids].map((id) => {
                  const document = index?.byId.get(id);
                  if (!index || !document) return null;
                  const topic = local.topics.get(id);
                  const file = document.file?.name;
                  const path = index.pathFor(document.portfolioId).label;
                  const hit = server.get(id);
                  const found =
                    matches?.passages.get(id) ??
                    (hit ? { items: hit.passages, more: hit.more } : null);
                  return (
                    <Command.Item
                      key={id}
                      value={`vault-result:doc:${id}`}
                      onSelect={() => go(document.id, topic?.passage ?? found?.items[0])}
                    >
                      <span className="flex flex-col px-2 py-1.5 text-sm">
                        <span className="flex min-h-10 items-center gap-2">
                          <FileText className="size-4 shrink-0 text-muted" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">
                              <Marked text={document.title} query={local.phrase} />
                            </span>
                            <span title={path} className="block truncate text-xs text-muted">
                              {file && file !== document.title ? `${file} · ` : ""}
                              {path}
                            </span>
                          </span>
                          {tools(id, document.title)}
                        </span>
                        {topic ? (
                          <span
                            className="block truncate pl-6 text-xs text-muted"
                            data-ui="topic-evidence"
                          >
                            {topic.semantic
                              ? t("Similitud semántica local")
                              : topicReason(topic.indirect, topic.terms)}
                          </span>
                        ) : null}
                        {topic?.passage ? (
                          <span
                            className="mt-1 line-clamp-2 pl-6 text-xs leading-5"
                            data-ui="topic-passage"
                          >
                            {topic.passage.page ? (
                              <span className="mr-1.5 rounded bg-elevated px-1.5 py-0.5 font-medium text-fg">
                                {t("Pág. {n}", { n: topic.passage.page })}
                                {topic.passage.ocr ? " · OCR" : ""}
                              </span>
                            ) : null}
                            {topic.passage.before}
                            <strong>{topic.passage.match}</strong>
                            {topic.passage.after}
                          </span>
                        ) : null}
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
                      value={`vault-result:content:${hit.id}`}
                      onSelect={() => go(hit.id, hit.passages[0])}
                    >
                      <span className="flex flex-col px-2 py-1.5 text-sm">
                        <span className="flex h-8 items-center gap-2">
                          <FileText className="size-4 shrink-0 text-muted" />
                          <span className="truncate">
                            <Marked text={hit.title} query={local.phrase} />
                          </span>
                          {tools(hit.id, hit.title)}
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
                      value={`vault-result:shared:${hit.shareId}:${hit.id}`}
                      onSelect={() => openShared(hit.shareId!, hit.id, hit.passages[0])}
                    >
                      <span className="flex flex-col px-2 py-1.5 text-sm">
                        <span className="flex h-8 items-center gap-2">
                          <Users className="size-4 shrink-0 text-muted" />
                          <span className="truncate">
                            <Marked text={hit.title} query={local.phrase} />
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
              {byTopic || space || tab === ALL ? null : (
                <Command.Group heading={t("Etiquetas")}>
                  {matches?.tags.map((tag) => (
                    <Command.Item
                      key={tag}
                      value={`etiqueta ${tag}`}
                      onSelect={() => changeQuery(`#${tag.replace(/^#/, "")}`)}
                    >
                      <Row icon={<span className="text-xs text-accent">#</span>} label={tag} />
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {names?.more || matches?.more ? (
                <Command.Item
                  value="vault-result:more"
                  onSelect={() => setLimit((size) => size + PAGE_SIZE)}
                >
                  <span className="block px-3 py-2 text-center text-sm text-accent">
                    {t("Ver más")}
                  </span>
                </Command.Item>
              ) : null}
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
