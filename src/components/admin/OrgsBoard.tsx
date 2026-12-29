import { Building2, ChevronRight, Plus, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { refreshInbox } from "@/app/inbox";
import { usePaged, type PageAsk } from "@/app/paged";
import { Pager } from "@/components/ui/Pager";
import { SearchField } from "@/components/ui/SearchField";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { TextAction } from "@/components/ui/TextAction";
import { treeRows } from "@/domain/orgs";
import {
  createOrgFn,
  deleteOrgFn,
  orgsState,
  orgState,
  renameOrgFn,
  setOrgMemberFn,
} from "@/server/orgs.functions";
import { t } from "@/app/i18n";

type OrgRow = Extract<Awaited<ReturnType<typeof orgsState>>, { ok: true }>["orgs"][number];

const loadOrgs = (ask: PageAsk) => orgsState({ data: ask });

/**
 * Organization tree with selected organization's children and members. Shares include
 * descendant members. Context menus create children, rename or delete organizations; empty tree
 * space creates a root organization.
 */
export function OrgsBoard() {
  const list = usePaged(loadOrgs);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState<{ parent: Parent | null } | null>(null);
  const [name, setName] = useState("");
  // Context-menu action requested for the selected organization.
  const [request, setRequest] = useState<{ kind: "rename" | "delete"; at: number } | null>(null);
  const menu = useContextMenu();
  const startCreate = (parent: Parent | null) => {
    setCreating({ parent });
    setName("");
  };

  const create = async () => {
    if (!creating) return;
    setError("");
    const result = await createOrgFn({ data: { name, parentId: creating.parent?.id ?? null } });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setCreating(null);
    setName("");
    await list.reload();
    // In a list with pages the new one may be in another: it is searched, to be seen in it.
    if (list.long) list.setQuery(name.trim());
    setSelected(result.id);
  };

  if (list.failed)
    return <p className="text-sm text-danger">{t("No se pudieron leer las organizaciones.")}</p>;
  if (!list.data) return <p className="text-sm text-muted">{t("Cargando…")}</p>;

  return (
    <div className="grid items-start gap-4 @5xl:grid-cols-[18rem_1fr]">
      <div
        data-ui="orgs-tree"
        className="max-h-[calc(100dvh-9rem)] self-start overflow-y-auto rounded-lg border border-line bg-surface p-2"
        onContextMenu={(event) =>
          menu.open(event, [{ label: t("Nueva organización"), onClick: () => startCreate(null) }])
        }
      >
        <div className="flex items-center justify-between px-2 pb-2">
          <span className="text-xs font-semibold tracking-wider text-muted uppercase">
            {t("Organizaciones")}
          </span>
          <button
            type="button"
            onClick={() => startCreate(null)}
            data-menu-label={t("Nueva organización")}
            className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-accent hover:text-fg"
          >
            <Plus className="size-3.5" />
            {t("Nueva")}
          </button>
        </div>
        {list.long ? (
          <div className="flex pb-2">
            <SearchField
              value={list.query}
              onChange={list.setQuery}
              placeholder={t("Buscar organización")}
            />
          </div>
        ) : null}
        {list.data.orgs.length === 0 ? (
          <p className="px-2 py-3 text-sm text-muted">
            {list.long ? t("Ninguna organización coincide.") : t("Todavía no hay organizaciones.")}
          </p>
        ) : null}
        <OrgTree
          orgs={list.data.orgs}
          selected={selected}
          onSelect={setSelected}
          onMenu={(event, org) => {
            menu.open(event, [
              { label: t("Nueva sub-organización"), onClick: () => startCreate(org) },
              {
                label: t("Renombrar"),
                onClick: () => {
                  setSelected(org.id);
                  setRequest({ kind: "rename", at: Date.now() });
                },
              },
              {
                label: t("Eliminar"),
                danger: true,
                onClick: () => {
                  setSelected(org.id);
                  setRequest({ kind: "delete", at: Date.now() });
                },
              },
            ]);
          }}
        />
        <Pager page={list.page} more={list.data.more} onPage={list.setPage} />
        {menu.element}
      </div>

      <div className="min-w-0 space-y-4">
        {creating ? (
          <form
            className="flex flex-wrap gap-2 rounded-lg border border-line bg-surface p-3"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <p className="w-full text-xs text-muted">
              {creating.parent
                ? t("Nueva sub-organización de {0}", { 0: creating.parent.path })
                : t("Nueva organización raíz")}
            </p>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-label={t("Nombre de la organización")}
              placeholder={t("Nombre")}
              autoFocus
              required
              className="h-11 min-w-0 flex-1 rounded-md border border-line bg-inset px-3 text-sm"
            />
            <button
              type="submit"
              className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
            >
              {t("Crear")}
            </button>
            <button
              type="button"
              onClick={() => setCreating(null)}
              className="h-11 rounded-md px-4 text-sm text-muted hover:text-fg"
            >
              {t("Cancelar")}
            </button>
          </form>
        ) : null}
        {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
        {selected ? (
          <OrgDetail
            key={selected}
            id={selected}
            reload={list.reload}
            onError={setError}
            request={request}
            onCreateChild={startCreate}
            onDeleted={(parentId) => {
              setSelected(parentId);
              void list.reload();
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

type Parent = { id: string; path: string };

function OrgTree({
  orgs,
  selected,
  onSelect,
  onMenu,
}: {
  orgs: OrgRow[];
  selected: string | null;
  onSelect: (id: string) => void;
  onMenu: (event: React.MouseEvent, org: OrgRow) => void;
}) {
  // Keep hover highlighting separate from the selected row.
  return (
    <ul className="flex flex-col gap-1 empty:hidden">
      {treeRows(orgs).map(({ row: org, depth, label }) => {
        const on = org.id === selected;
        return (
          <li key={org.id}>
            <button
              type="button"
              onClick={() => onSelect(org.id)}
              onContextMenu={(event) => {
                onSelect(org.id);
                onMenu(event, org);
              }}
              aria-current={on ? "true" : undefined}
              title={label === org.name ? undefined : label}
              className={`flex h-9 w-full items-center gap-1.5 rounded-md pr-2 text-left text-sm ${
                on ? "bg-elevated text-fg" : "text-muted hover:bg-elevated hover:text-fg"
              }`}
              style={{ paddingLeft: 8 + depth * 14 }}
            >
              {org.hasChildren ? (
                <ChevronRight className="size-3.5 shrink-0 rotate-90 text-faint" />
              ) : (
                <span className="w-3.5 shrink-0" />
              )}
              <Building2 className={`size-3.5 shrink-0 ${on ? "text-accent" : "text-faint"}`} />
              <span className="min-w-0 flex-1 truncate">{label}</span>
              <span className="shrink-0 text-[11px] text-faint tabular-nums">{org.members}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function OrgDetail({
  id,
  reload,
  onError,
  onCreateChild,
  onDeleted,
  request,
}: {
  id: string;
  reload: () => Promise<void>;
  onError: (message: string) => void;
  request: { kind: "rename" | "delete"; at: number } | null;
  onCreateChild: (parent: Parent) => void;
  onDeleted: (parentId: string | null) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  /** The new name as it is written; null while it has not been touched. */
  const [draft, setDraft] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const list = usePaged(useCallback((ask: PageAsk) => orgState({ data: { ...ask, id } }), [id]));
  useEffect(() => {
    if (!request) return;
    if (request.kind === "rename") {
      setDraft(null);
      setRenaming(true);
    } else setConfirming(true);
    // Run only when a new action request arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.at]);
  // Those in it come first as they were when the list was read, and what is ticked since then
  // is kept here: shown at once, saved one change after another. Ticking never moves a row from
  // under the pointer.
  const [ticked, setTicked] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [counts, setCounts] = useState<{ members: number; reach: number } | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);

  if (list.failed)
    return <p className="text-sm text-danger">{t("No se pudieron leer las organizaciones.")}</p>;
  if (!list.data) return <p className="text-sm text-muted">{t("Cargando…")}</p>;
  const { org, people } = list.data;
  const { members, reach } = counts ?? org;

  const toggle = (userId: string, on: boolean) => {
    const mark = (value: boolean) => setTicked((before) => new Map(before).set(userId, value));
    mark(on);
    setCounts({ members: members + (on ? 1 : -1), reach });
    pending.current += 1;
    saving.current = saving.current.then(async () => {
      const result = await setOrgMemberFn({ data: { id, userId, member: on } }).catch(() => ({
        ok: false as const,
        error: "No se pudo guardar.",
      }));
      pending.current -= 1;
      if (!result.ok) {
        onError(result.error);
        mark(!on);
        setCounts((now) => now && { ...now, members: now.members + (on ? -1 : 1) });
      } else if (pending.current === 0) setCounts({ members: result.members, reach: result.reach });
      await reload();
      // Being in an organization may open its workspace.
      refreshInbox();
    });
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-line bg-surface p-4">
        <p className="text-xs text-faint">{org.path}</p>
        {renaming ? (
          <form
            className="mt-2 flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void renameOrgFn({ data: { id, name: draft ?? org.name } }).then(async (result) => {
                if (!result.ok) onError(result.error);
                else {
                  await Promise.all([list.reload(), reload()]);
                  setRenaming(false);
                }
              });
            }}
          >
            <input
              value={draft ?? org.name}
              onChange={(event) => setDraft(event.target.value)}
              aria-label={t("Nuevo nombre")}
              autoFocus
              className="h-11 min-w-0 flex-1 rounded-md border border-line bg-inset px-3 text-sm"
            />
            <button
              type="submit"
              className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
            >
              {t("Guardar")}
            </button>
            <button
              type="button"
              onClick={() => setRenaming(false)}
              className="h-11 rounded-md px-4 text-sm text-muted hover:text-fg"
            >
              {t("Cancelar")}
            </button>
          </form>
        ) : (
          <h2 className="mt-1 font-serif text-2xl">{org.name}</h2>
        )}
        <p className="mt-2 text-sm text-muted">
          {members} {t("miembros directos ·")} {reach} {t("con sus sub-organizaciones")}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <TextAction onClick={() => onCreateChild(org)}>{t("Nueva sub-organización")}</TextAction>
          {!renaming ? (
            <TextAction
              onClick={() => {
                setDraft(null);
                setRenaming(true);
              }}
            >
              {t("Renombrar")}
            </TextAction>
          ) : null}
          {confirming ? (
            <span className="flex items-center gap-3 text-sm">
              <span className="text-muted">{t("¿Borrar con sus sub-organizaciones?")}</span>
              <TextAction
                tone="danger"
                onClick={() => {
                  void deleteOrgFn({ data: { id } }).then((result) => {
                    if (!result.ok) onError(result.error);
                    else onDeleted(org.parentId);
                  });
                }}
              >
                {t("Sí")}
              </TextAction>
              <TextAction onClick={() => setConfirming(false)}>{t("No")}</TextAction>
            </span>
          ) : (
            <TextAction tone="danger" onClick={() => setConfirming(true)}>
              {t("Eliminar")}
            </TextAction>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-line bg-surface">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <Users className="size-4 text-faint" />
          <span className="text-xs font-semibold tracking-wider text-muted uppercase">
            {t("Miembros")}
          </span>
          <span className="rounded-full bg-elevated px-1.5 text-[11px] leading-5 text-muted tabular-nums">
            {members}
          </span>
        </div>
        <div className="p-3">
          <SearchField
            value={list.query}
            onChange={list.setQuery}
            placeholder={t("Buscar usuario")}
          />
          <ul data-ui="org-people" className="mt-2 h-80 overflow-y-auto">
            {people.length === 0 ? (
              <li className="px-1 py-2 text-sm text-muted">{t("Ningún usuario coincide.")}</li>
            ) : null}
            {people.map((person) => (
              <li key={person.id}>
                <label className="flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2 text-sm hover:bg-elevated">
                  <input
                    type="checkbox"
                    checked={ticked.get(person.id) ?? person.member}
                    aria-label={person.name}
                    onChange={(event) => toggle(person.id, event.target.checked)}
                  />
                  <span className="min-w-0 flex-1 truncate">{person.name}</span>
                  {person.loginName ? (
                    <span className="text-xs text-faint">{person.loginName}</span>
                  ) : null}
                </label>
              </li>
            ))}
          </ul>
          <Pager page={list.page} more={list.data.more} onPage={list.setPage} />
        </div>
      </div>
    </div>
  );
}
