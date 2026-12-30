import { MessageSquare, Plus, X } from "lucide-react";
import { useState } from "react";
import { usePaged, type PageAsk } from "@/app/paged";
import { usePeople } from "@/app/people";
import { usePluginEnabled } from "@/app/plugins";
import { PostingDialog } from "@/components/chat/PostingDialog";
import { Modal } from "@/components/ui/Modal";
import { Pager } from "@/components/ui/Pager";
import { SearchField } from "@/components/ui/SearchField";
import { SizeField } from "@/components/ui/SizeField";
import { treeRows } from "@/domain/orgs";
import { formatBytes } from "@/domain/space";
import {
  createOrgWorkspace,
  setWorkspaceAdmin,
  setWorkspaceSpace,
  workspaceCandidates,
  workspaceOverview,
} from "@/server/workspace.functions";
import { t } from "@/app/i18n";

const loadPage = (ask: PageAsk) => workspaceOverview({ data: ask });
const NOBODY: ReadonlySet<string> = new Set();

/**
 * Organization workspace quotas and administrators. Descendant allocations consume the parent
 * quota; see server/workspace.ts.
 */
export function WorkspaceBoard() {
  const chat = usePluginEnabled("chat");
  const list = usePaged(loadPage);
  const { data } = list;
  /** The organization whose administrator is being searched. */
  const [adding, setAdding] = useState<{ orgId: string; name: string } | null>(null);
  /** The organization whose chat is being set. */
  const [posting, setPosting] = useState<string | null>(null);
  const [error, setError] = useState("");

  if (list.failed)
    return (
      <p className="text-sm text-danger">{t("No se pudieron leer los espacios de trabajo.")}</p>
    );
  if (!data) return <p className="text-sm text-faint">{t("Cargando…")}</p>;
  if (data.items.length === 0 && !list.long)
    return <p className="text-sm text-muted">{t("Todavía no hay organizaciones.")}</p>;

  const run = async (action: () => Promise<{ ok: boolean; error?: string }>) => {
    setError("");
    const result = await action().catch(() => ({ ok: false, error: "No se pudo guardar." }));
    if (!result.ok) {
      setError(result.error ?? "No se pudo guardar.");
      return result.error ?? "No se pudo guardar.";
    }
    await list.reload();
    return null;
  };

  const addAdmin = (orgId: string, userId: string) =>
    void run(() => setWorkspaceAdmin({ data: { orgId, userId, admin: true } }));

  return (
    <div data-ui="workspace-board" className="space-y-3">
      {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
      {list.long ? (
        <div className="flex">
          <SearchField
            value={list.query}
            onChange={list.setQuery}
            placeholder={t("Buscar organización")}
          />
        </div>
      ) : null}
      {data.items.length === 0 ? (
        <p className="text-sm text-muted">{t("Ninguna organización coincide.")}</p>
      ) : null}
      <div className="overflow-x-auto rounded-md border border-line">
        <table className="w-full min-w-[46rem] table-fixed text-sm">
          <colgroup>
            <col />
            <col className="w-64" />
            <col className="w-36" />
            <col className="w-56" />
          </colgroup>
          <thead className="bg-inset text-left text-xs text-faint">
            <tr>
              <th className="px-3 py-2 font-medium">{t("Organización")}</th>
              <th className="px-3 py-2 font-medium">{t("Administradores")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("Usado")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("Espacio")}</th>
            </tr>
          </thead>
          <tbody>
            {treeRows(data.items).map(({ row: item, depth, label }) => {
              const { name } = item;
              const ws = item.workspace;
              return (
                <tr key={item.id} className="border-t border-line align-middle">
                  <td className="min-w-0 px-3 py-2">
                    <span
                      className="block truncate text-fg"
                      style={{ paddingLeft: `${depth * 1.25}rem` }}
                      title={item.path}
                    >
                      {label}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {ws ? (
                      <div className="flex flex-wrap items-center gap-1">
                        {ws.admins.map((admin) => (
                          <span
                            key={admin.id}
                            className="inline-flex h-7 max-w-full items-center gap-1 rounded-full bg-elevated pr-1 pl-2.5 text-xs text-fg"
                          >
                            <span className="truncate">{admin.name}</span>
                            <button
                              type="button"
                              aria-label={t("Quitar a {0}", { 0: admin.name })}
                              title={t("Quitar a {0}", { 0: admin.name })}
                              onClick={() =>
                                void run(() =>
                                  setWorkspaceAdmin({
                                    data: { orgId: item.id, userId: admin.id, admin: false },
                                  }),
                                )
                              }
                              className="grid size-5 place-items-center rounded-full text-faint hover:text-fg"
                            >
                              <X className="size-3" />
                            </button>
                          </span>
                        ))}
                        {ws.candidates ? (
                          <select
                            value=""
                            aria-label={t("Añadir administrador")}
                            onChange={(event) => {
                              if (event.target.value) addAdmin(item.id, event.target.value);
                            }}
                            className="h-7 max-w-[9rem] rounded-full border border-line bg-inset px-2 text-xs text-muted"
                          >
                            <option value="">{t("+ Administrador")}</option>
                            {ws.candidates
                              .filter((user) => !ws.admins.some((admin) => admin.id === user.id))
                              .map((user) => (
                                <option key={user.id} value={user.id}>
                                  {user.name}
                                </option>
                              ))}
                          </select>
                        ) : (
                          <button
                            type="button"
                            aria-label={t("Añadir administrador")}
                            onClick={() => setAdding({ orgId: item.id, name })}
                            className="h-7 max-w-[9rem] rounded-full border border-line bg-inset px-2 text-xs text-muted hover:text-fg"
                          >
                            {t("+ Administrador")}
                          </button>
                        )}
                        {chat ? (
                          <button
                            type="button"
                            title={t("Quién puede escribir")}
                            aria-label={t("Quién puede escribir en el chat de {0}", { 0: name })}
                            onClick={() => setPosting(item.id)}
                            className="grid size-7 shrink-0 place-items-center rounded-full border border-line bg-inset text-muted hover:text-fg"
                          >
                            <MessageSquare className="size-3.5" />
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 text-right text-muted tabular-nums">
                    {ws ? (
                      <>
                        <span className="block">{formatBytes(ws.used)}</span>
                        {ws.given ? (
                          <span className="block text-xs text-faint">
                            {t("{0} a sus organizaciones", { 0: formatBytes(ws.given) })}
                          </span>
                        ) : null}
                      </>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
                    {ws ? (
                      <SizeField
                        value={ws.bytes}
                        label={t("Espacio de {0}", { 0: name })}
                        onSave={(bytes) =>
                          run(() => setWorkspaceSpace({ data: { orgId: item.id, bytes } }))
                        }
                      />
                    ) : (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() =>
                            void run(() => createOrgWorkspace({ data: { orgId: item.id } }))
                          }
                          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-3 text-xs text-fg hover:bg-elevated"
                        >
                          <Plus className="size-3.5" />
                          {t("Crear espacio de trabajo")}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Pager page={list.page} more={data.more} onPage={list.setPage} />
      {posting ? (
        <PostingDialog place={{ orgId: posting }} onClose={() => setPosting(null)} />
      ) : null}
      {adding ? (
        <AdministratorDialog
          {...adding}
          onClose={() => setAdding(null)}
          onPick={(userId) => {
            setAdding(null);
            addAdmin(adding.orgId, userId);
          }}
        />
      ) : null}
    </div>
  );
}

/** Search among an organization's people, when they are too many for a menu. */
function AdministratorDialog({
  orgId,
  name,
  onClose,
  onPick,
}: {
  orgId: string;
  name: string;
  onClose: () => void;
  onPick: (userId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const people = usePeople(
    (text) => workspaceCandidates({ data: { orgId, query: text } }),
    query,
    NOBODY,
  );
  return (
    <Modal title={t("Administrador de {0}", { 0: name })} onClose={onClose}>
      <div className="flex">
        <SearchField value={query} onChange={setQuery} placeholder={t("Buscar usuario")} />
      </div>
      <ul className="mt-2 h-80 overflow-y-auto">
        {people === null ? (
          <li className="px-2 py-2 text-sm text-muted">{t("Cargando…")}</li>
        ) : null}
        {people?.length === 0 ? (
          <li className="px-2 py-2 text-sm text-muted">{t("Ningún usuario coincide.")}</li>
        ) : null}
        {people?.map((person) => (
          <li key={person.id}>
            <button
              type="button"
              onClick={() => onPick(person.id)}
              className="flex min-h-10 w-full items-center gap-3 rounded-md px-2 text-left text-sm hover:bg-elevated"
            >
              <span className="min-w-0 flex-1 truncate">{person.name}</span>
              <span className="text-xs text-faint">{person.loginName}</span>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
