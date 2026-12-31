import { trailTo } from "@/domain/vault/desktop";
import { File, FileText, LogOut, MonitorX, Search, Shield, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Command } from "cmdk";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { initials, useAccountProfile } from "@/app/account-profile";
import { leaveApp } from "@/app/leave";
import { useLightHub } from "@/app/light-hub";
import { exactPhraseFilter, findPassages, type Passage } from "@/domain/search-text";
import { useTableIndex } from "@/app/table-index";
import { useVault } from "@/app/vault/store";
import { Marked, PassageLines } from "@/components/vault/SearchPhrase";
import { useContentSearch } from "@/components/vault/use-content-search";
import { useCurrentUser } from "@/lib/auth/use-current-user";
import { Mark } from "@/components/brand/Mark";
import { t } from "@/app/i18n";

export function ChromeHeader() {
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <header
        data-ui="topbar"
        className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface px-3"
      >
        <Link
          to="/"
          aria-label={t("Inicio")}
          onClick={() => useVault.getState().showStart()}
          // Avoid leaving a caret in the logo that navigation could move into a text field.
          onMouseDown={(event) => event.preventDefault()}
          className="flex h-11 shrink-0 items-center gap-0.5 rounded-md pr-1 text-fg transition-opacity select-none hover:opacity-80"
        >
          <Mark />
          <span className="font-semibold tracking-tight">{t("Grafito")}</span>
        </Link>
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-md bg-inset px-3 text-left text-sm text-muted"
        >
          <Search className="size-4 shrink-0" />
          <span className="truncate">{t("Buscar")}</span>
          <span className="ml-auto hidden text-xs text-muted lg:inline">{t("Ctrl K")}</span>
        </button>
        <AccountMenu />
      </header>
      {searchOpen ? <NoteSearch onClose={() => setSearchOpen(false)} /> : null}
    </>
  );
}

export function AccountMenu({
  up = false,
  withAdmin = true,
  onAccount,
}: {
  /** Open above the button, as from the desktop's taskbar. */
  up?: boolean;
  /** On the desktop the administration is an icon of its own. */
  withAdmin?: boolean;
  /** On the desktop the account opens in a window. */
  onAccount?: () => void;
} = {}) {
  const profile = useAccountProfile();
  const light = useLightHub();
  const userId = useCurrentUser()?.id;
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [open, setOpen] = useState(false);
  const [unsent, setUnsent] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // Release pointer-triggered focus when closing; retain keyboard focus and its ring.
  const byPointer = useRef(false);
  const letters = initials(profile.displayName);

  useEffect(() => {
    if (open || !byPointer.current) return;
    byPointer.current = false;
    if (document.activeElement === button.current) button.current?.blur();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const go = (to: "/" | "/admin" | "/account") => {
    setOpen(false);
    void navigate({ to });
  };

  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        aria-label={t("Cuenta")}
        aria-expanded={open}
        aria-haspopup="menu"
        onPointerDown={() => {
          byPointer.current = true;
        }}
        onClick={() => {
          setUnsent(false);
          setOpen((value) => !value);
        }}
        className="grid h-11 w-11 place-items-center rounded-md [-webkit-tap-highlight-color:transparent]"
      >
        <span className="grid size-8 place-items-center rounded-full bg-accent text-xs font-semibold text-accent-fg">
          {letters}
        </span>
      </button>
      {open ? (
        <div
          role="menu"
          data-ui="popover"
          className={`absolute right-0 z-30 w-56 rounded-md border border-line bg-surface p-1 shadow-2xl ${
            up ? "bottom-full mb-1" : "mt-1"
          }`}
        >
          <p className="truncate px-3 py-2 text-sm font-medium">{profile.displayName}</p>
          {withAdmin && (profile.isAdmin || profile.canAdmin) && pathname !== "/admin" ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => go("/admin")}
              className="flex h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-fg hover:bg-elevated"
            >
              <Shield className="size-4 text-muted" />
              {t("Administración")}
            </button>
          ) : null}
          {pathname !== "/account" ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                if (!onAccount) return go("/account");
                setOpen(false);
                onAccount();
              }}
              className="flex h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-fg hover:bg-elevated"
            >
              <UserRound className="size-4 text-muted" />
              {t("Cuenta")}
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void leaveApp();
            }}
            className="flex h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-fg hover:bg-elevated"
          >
            <LogOut className="size-4 text-muted" />
            {t("Salir")}
          </button>
          {light ? null : (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setUnsent(false);
                void leaveApp(userId).then((left) => setUnsent(!left));
              }}
              className="flex h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-fg hover:bg-elevated"
            >
              <MonitorX className="size-4 text-muted" />
              {t("Salir y olvidar este equipo")}
            </button>
          )}
          {unsent ? (
            <p role="alert" className="px-3 py-2 text-xs text-danger">
              {t("Hay cambios sin guardar en el servidor. No se cerró la sesión.")}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function NoteSearch({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const userId = useCurrentUser()?.id;
  const documents = useVault((view) => view.documents);
  const tableText = useTableIndex((state) => state.text);
  const [query, setQuery] = useState("");
  const { hits: indexed, unavailable } = useContentSearch(query);

  useEffect(() => {
    if (userId) useVault.getState().openVaultFor(userId);
  }, [userId]);
  const portfolios = useVault((view) => view.portfolios);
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
    (hit) => hit.passages.length > 0 && known.has(hit.id) && !localPassages.has(hit.id),
  );

  const openNote = (id: string, passage: Passage | null = null) => {
    useVault.getState().setSearchPlace(passage && { docId: id, query, passage });
    useVault.getState().setActive(id);
    onClose();
    void navigate({ to: "/" });
  };

  return (
    <div
      data-ui="overlay"
      className="fixed inset-0 z-40 flex items-start justify-center bg-inset/80 px-4 pt-24"
      onMouseDown={onClose}
    >
      <Command
        label={t("Buscar notas")}
        vimBindings={false}
        filter={exactPhraseFilter}
        onMouseDown={(event) => event.stopPropagation()}
        data-ui="dialog"
        className="w-full max-w-lg overflow-hidden rounded-lg border border-line bg-surface shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-line px-3">
          <Search className="size-4 text-faint" />
          <Command.Input
            autoFocus
            placeholder={t("Buscar por título o contenido")}
            onValueChange={setQuery}
            className="h-12 w-full bg-transparent text-sm text-fg outline-none placeholder:text-faint"
          />
        </div>
        <Command.List className="max-h-80 overflow-y-auto p-2">
          {unavailable ? (
            <p className="px-3 py-2 text-xs text-muted">
              {t(
                "La búsqueda en el contenido de los archivos no está disponible: Grafeno no responde.",
              )}
            </p>
          ) : null}
          <Command.Empty className="px-3 py-8 text-center text-sm text-muted">
            {t("Sin resultados")}
          </Command.Empty>
          <Command.Group heading={t("Notas")}>
            {documents.map((document) => {
              const found = localPassages.get(document.id);
              const around =
                found?.items.map((item) => `${item.before}${item.match}${item.after}`).join(" ") ??
                "";
              return (
                <Command.Item
                  key={document.id}
                  value={`${document.title} ${portfolioName(document.portfolioId)} ${around || document.content.slice(0, 180)}`}
                  onSelect={() => openNote(document.id, found?.items[0])}
                >
                  <span className="flex flex-col px-2 py-1.5 text-sm">
                    <span className="flex h-8 items-center gap-2">
                      {document.kind === "file" ? (
                        <File className="size-4 shrink-0 text-muted" />
                      ) : (
                        <FileText className="size-4 shrink-0 text-muted" />
                      )}
                      <span className="truncate">
                        <Marked text={document.title} query={query} />
                      </span>
                      <span className="ml-auto max-w-[50%] shrink-0 truncate text-xs text-faint">
                        {portfolioName(document.portfolioId)}
                      </span>
                    </span>
                    {found ? (
                      <PassageLines
                        passages={found.items}
                        more={found.more}
                        moreLabel={t("y {n} coincidencias más", { n: found.more })}
                        onPick={(passage) => openNote(document.id, passage)}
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
                  onSelect={() => openNote(hit.id, hit.passages[0])}
                >
                  <span className="flex flex-col px-2 py-1.5 text-sm">
                    <span className="flex h-8 items-center gap-2">
                      {hit.kind === "file" ? (
                        <File className="size-4 shrink-0 text-muted" />
                      ) : (
                        <FileText className="size-4 shrink-0 text-muted" />
                      )}
                      <span className="truncate">
                        <Marked text={hit.title} query={query} />
                      </span>
                    </span>
                    <PassageLines
                      passages={hit.passages}
                      more={hit.more}
                      moreLabel={t("y {n} coincidencias más", { n: hit.more })}
                      onPick={(passage) => openNote(hit.id, passage)}
                    />
                  </span>
                </Command.Item>
              ))}
            </Command.Group>
          ) : null}
        </Command.List>
      </Command>
    </div>
  );
}
