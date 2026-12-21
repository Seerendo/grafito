import { Search } from "lucide-react";
import { usePaged, type PageAsk } from "@/app/paged";
import { Pager } from "@/components/ui/Pager";
import { SizeField } from "@/components/ui/SizeField";
import { formatBytes } from "@/domain/space";
import {
  portfolioSpacesPage,
  setDefaultUserSpace,
  setPortfolioSpace,
  setUserSpace,
  userSpaces,
} from "@/server/space.functions";
import { t } from "@/app/i18n";

const loadUsers = (ask: PageAsk) => userSpaces({ data: ask });
const loadPortfolios = (ask: PageAsk) => portfolioSpacesPage({ data: ask });

/**
 * Storage administration requires space.manage and controls default/user quotas and portfolio
 * quotas. Owners and portfolio administrators allocate member space in the storage-permissions
 * dialog. Fixed column widths keep tables aligned.
 */
export function QuotaBoard({ view }: { view: "users" | "portfolios" }) {
  return view === "users" ? <UserQuotas /> : <PortfolioQuotas />;
}

function Filter({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  return (
    <label className="flex h-10 items-center gap-2 rounded-md border border-line bg-inset px-3 text-sm text-muted">
      <Search className="size-4 shrink-0" />
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t("Filtrar")}
        className="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-faint"
      />
    </label>
  );
}

/** What a size field shows after saving: the reason it was refused, or nothing. */
const saved = (result: { ok: boolean; error?: string }, reload: () => Promise<void>) => {
  if (!result.ok) return result.error ?? "No se pudo guardar.";
  void reload();
  return null;
};

function UserQuotas() {
  const list = usePaged(loadUsers);
  const { data } = list;
  if (list.failed) return <p className="text-sm text-danger">{t("No se pudo leer el espacio.")}</p>;
  if (!data) return <p className="text-sm text-faint">{t("Cargando…")}</p>;
  return (
    <div data-ui="quota-board" className="space-y-6">
      <section className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface p-4">
        <span className="min-w-0 flex-1 text-sm text-fg">
          {t("Espacio personal de cada usuario, si no tiene uno propio")}
        </span>
        <SizeField
          value={data.defaultLimit}
          label={t("Espacio por defecto")}
          onSave={async (bytes) =>
            saved(await setDefaultUserSpace({ data: { bytes } }), list.reload)
          }
        />
      </section>
      <Filter value={list.query} onChange={list.setQuery} />
      <section>
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="w-full min-w-[34rem] table-fixed text-sm">
            <colgroup>
              <col />
              <col className="w-28" />
              <col className="w-56" />
            </colgroup>
            <thead className="bg-inset text-left text-xs text-faint">
              <tr>
                <th className="px-3 py-2 font-medium">{t("Usuario")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("Usado")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("Espacio")}</th>
              </tr>
            </thead>
            <tbody>
              {data.users.map((user) => (
                <tr key={user.id} className="border-t border-line align-middle">
                  <td className="min-w-0 px-3 py-2">
                    <span className="block truncate text-fg">{user.name || user.loginName}</span>
                    {user.loginName && user.name ? (
                      <span className="block truncate text-xs text-faint">{user.loginName}</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 text-right text-muted tabular-nums">
                    {formatBytes(user.used)}
                  </td>
                  <td className="px-3 py-2">
                    {user.exempt ? (
                      <span data-ui="space-exempt" className="block text-right text-muted">
                        {t("Sin tope (administrador)")}
                      </span>
                    ) : (
                      <SizeField
                        value={user.limit}
                        label={t("Espacio de {0}", { 0: user.name || user.loginName })}
                        onSave={async (bytes) =>
                          saved(
                            await setUserSpace({ data: { userId: user.id, bytes } }),
                            list.reload,
                          )
                        }
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <Pager page={list.page} more={data.more} onPage={list.setPage} />
    </div>
  );
}

function PortfolioQuotas() {
  const list = usePaged(loadPortfolios);
  const { data } = list;
  if (list.failed) return <p className="text-sm text-danger">{t("No se pudo leer el espacio.")}</p>;
  if (!data) return <p className="text-sm text-faint">{t("Cargando…")}</p>;
  return (
    <div data-ui="quota-board" className="space-y-6">
      <Filter value={list.query} onChange={list.setQuery} />
      <section>
        {data.portfolios.length === 0 ? (
          <p className="text-sm text-faint italic">{t("Nada coincide.")}</p>
        ) : (
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="w-full min-w-[42rem] table-fixed text-sm">
              <colgroup>
                <col />
                <col className="w-40" />
                <col className="w-28" />
                <col className="w-56" />
              </colgroup>
              <thead className="bg-inset text-left text-xs text-faint">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("Portafolio")}</th>
                  <th className="px-3 py-2 font-medium">{t("Dueño")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("Usado")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("Espacio")}</th>
                </tr>
              </thead>
              <tbody>
                {data.portfolios.map((portfolio) => (
                  <tr
                    key={`${portfolio.ownerId}/${portfolio.id}`}
                    className="border-t border-line align-middle"
                  >
                    <td className="truncate px-3 py-2 text-fg" title={portfolio.path}>
                      {portfolio.path}
                    </td>
                    <td className="truncate px-3 py-2 text-muted">{portfolio.ownerName}</td>
                    <td className="px-3 py-2 text-right text-muted tabular-nums">
                      {formatBytes(portfolio.used)}
                    </td>
                    <td className="px-3 py-2">
                      <SizeField
                        value={portfolio.limit}
                        label={t("Espacio de {0}", { 0: portfolio.path })}
                        onSave={async (bytes) =>
                          saved(
                            await setPortfolioSpace({
                              data: {
                                portfolioId: portfolio.id,
                                ownerId: portfolio.ownerId,
                                bytes,
                              },
                            }),
                            list.reload,
                          )
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <Pager page={list.page} more={data.more} onPage={list.setPage} />
    </div>
  );
}
