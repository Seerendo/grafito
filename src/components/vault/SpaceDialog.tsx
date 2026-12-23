import { useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { SizeField } from "@/components/ui/SizeField";
import { UsageMeter } from "@/components/ui/UsageMeter";
import { formatBytes } from "@/domain/space";
import {
  portfolioSpace,
  replicateWorkspaceAccess,
  setMemberAccess,
  setMemberSpace,
  setPortfolioSpace,
  setWorkspaceAccess,
  setWorkspaceDownload,
  setWorkspaceOrgAccess,
  type SpaceMember,
} from "@/server/space.functions";
import { t } from "@/app/i18n";
import { FolderClass } from "./FolderClass";

type State = {
  name: string;
  used: number;
  limit: number | null;
  canManage: boolean;
  canSetLimit: boolean;
  workspace: boolean;
  orgAccess: "read" | "edit" | null;
  orgDownload: boolean;
  replicated: boolean;
  subfolders: number;
  ownDocuments: number;
  members: SpaceMember[];
};

const ACCESS_LABEL: Record<SpaceMember["access"], string> = {
  owner: "Dueño",
  none: "Sin acceso",
  read: "Solo lectura",
  edit: "Puede editar",
  admin: "Administrador",
};

/**
 * Portfolio storage and permissions for owned or shared content. Portfolio administrators
 * allocate member space and access. The total is set by system administrators or, in a folder of
 * a workspace, by those who administer it. See server/space.functions.ts.
 */
export function SpaceDialog({
  portfolioId,
  shareId,
  onClose,
}: {
  portfolioId: string;
  shareId?: string;
  onClose: () => void;
}) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [replicate, setReplicate] = useState(false);
  const [replicating, setReplicating] = useState<"" | "busy" | "done">("");
  const scope = { portfolioId, ...(shareId ? { shareId } : {}) };

  const load = async () => {
    const result = await portfolioSpace({ data: scope }).catch(() => null);
    if (!result?.ok) setError("No tienes acceso a este portafolio.");
    else {
      setState(result);
      setReplicate(result.replicated);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [portfolioId, shareId]);

  const apply = (result: ({ ok: true } & State) | { ok: false; error: string }): string | null => {
    if (!result.ok) return result.error;
    setReplicating("");
    setState(result);
    return null;
  };

  /** null: everyone. */
  const setDownload = (userId: string | null, allowed: boolean) =>
    void setWorkspaceDownload({ data: { ...scope, userId, allowed } })
      .catch(() => ({ ok: false as const, error: "No se pudieron aplicar los permisos." }))
      .then((result) => {
        const failed = apply(result);
        if (failed) setError(failed);
      });

  return (
    <Modal title={t("Espacio y permisos")} onClose={onClose} wide>
      {error ? (
        <p className="text-sm text-danger">{t(error)}</p>
      ) : !state ? (
        <p className="text-sm text-faint">{t("Cargando…")}</p>
      ) : (
        <div data-ui="space-dialog" className="space-y-5">
          <section>
            <p className="truncate text-sm text-muted">{state.name}</p>
            <div className="mt-1 flex flex-wrap items-end gap-x-4 gap-y-2">
              <p className="text-sm text-fg">
                {state.limit === null
                  ? t("{used} usados · sin tope", { used: formatBytes(state.used) })
                  : t("{used} de {limit}", {
                      used: formatBytes(state.used),
                      limit: formatBytes(state.limit),
                    })}
              </p>
              {state.canSetLimit ? (
                <div className="ml-auto flex items-center gap-2 text-xs text-muted">
                  <span>{t("Espacio del portafolio")}</span>
                  <SizeField
                    value={state.limit}
                    label={t("Espacio del portafolio")}
                    onSave={async (bytes) => {
                      const result = await setPortfolioSpace({ data: { ...scope, bytes } });
                      if (!result.ok) return result.error;
                      await load();
                      return null;
                    }}
                  />
                </div>
              ) : null}
            </div>
            {state.limit ? (
              <UsageMeter percent={(state.used / state.limit) * 100} label={t("Espacio usado")} />
            ) : null}
          </section>

          <FolderClass scope={scope} />

          {state.workspace && !state.canManage ? null : (
            <section>
              <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">
                {state.canManage ? t("Usuarios") : t("Tu espacio aquí")}
              </h3>
              {state.workspace && state.canManage ? (
                <p className="mb-2 text-xs text-muted">
                  {t("Sin acceso, ve el espacio pero no lo que hay en esta carpeta.")}
                </p>
              ) : null}
              {state.workspace && state.canManage ? (
                <label className="mb-3 flex items-start gap-2 text-sm text-fg">
                  <input
                    type="checkbox"
                    checked={replicate}
                    onChange={(event) => setReplicate(event.target.checked)}
                    className="mt-1"
                  />
                  <span>
                    <span className="block">{t("Replicar en subportafolios")}</span>
                    <span className="block text-xs text-muted">
                      {t(
                        "Al dar o quitar el acceso, aplicarlo también a los portafolios y documentos de dentro.",
                      )}
                    </span>
                  </span>
                </label>
              ) : null}
              {state.workspace &&
              state.canManage &&
              replicate &&
              (state.subfolders > 0 || state.ownDocuments > 0) ? (
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    data-ui="replicate-access"
                    disabled={replicating === "busy"}
                    onClick={() => {
                      setReplicating("busy");
                      void replicateWorkspaceAccess({ data: scope })
                        .catch(() => ({
                          ok: false as const,
                          error: "No se pudieron aplicar los permisos.",
                        }))
                        .then((result) => {
                          const failed = apply(result);
                          if (failed) setError(failed);
                          else setReplicating("done");
                        });
                    }}
                    className="h-9 rounded-md border border-line px-3 text-sm text-fg hover:bg-elevated disabled:opacity-50"
                  >
                    {state.subfolders > 0
                      ? t("Aplicar estos permisos a los {0} portafolios de dentro", {
                          0: state.subfolders,
                        })
                      : t("Aplicar estos permisos a los documentos de dentro")}
                  </button>
                  {state.ownDocuments > 0 ? (
                    <span data-ui="own-documents" className="text-sm text-muted">
                      {state.ownDocuments === 1
                        ? t("1 documento de dentro perderá sus permisos propios")
                        : t("{0} documentos de dentro perderán sus permisos propios", {
                            0: state.ownDocuments,
                          })}
                    </span>
                  ) : null}
                  {replicating === "done" ? (
                    <span role="status" className="text-sm text-muted">
                      {t("Aplicados")}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {state.workspace && state.canManage ? (
                <label className="mb-3 flex items-center justify-between gap-3 text-sm text-fg">
                  <span>{t("Toda la organización")}</span>
                  <select
                    data-ui="org-access"
                    value={state.orgAccess ?? "none"}
                    aria-label={t("Permiso de toda la organización")}
                    onChange={(event) => {
                      const value = event.target.value;
                      const access = value === "read" || value === "edit" ? value : null;
                      void setWorkspaceOrgAccess({ data: { ...scope, access, replicate } }).then(
                        (result) => {
                          const failed = apply(result);
                          if (failed) setError(failed);
                        },
                      );
                    }}
                    className="h-9 w-48 rounded-md border border-line bg-inset px-2 text-sm text-fg"
                  >
                    <option value="none">{t("Persona por persona")}</option>
                    <option value="read">{t("Solo lectura")}</option>
                    <option value="edit">{t("Puede editar")}</option>
                  </select>
                </label>
              ) : null}
              {state.workspace && state.canManage ? (
                <label className="mb-3 flex items-start gap-2 text-sm text-fg">
                  <input
                    type="checkbox"
                    data-ui="org-download"
                    checked={state.orgDownload}
                    onChange={(event) => setDownload(null, event.target.checked)}
                    className="mt-1"
                  />
                  <span>
                    <span className="block">{t("Quien ve esta carpeta puede descargar")}</span>
                    <span className="block text-xs text-muted">
                      {t("Vale también para lo de dentro. Se puede cambiar por persona.")}
                    </span>
                  </span>
                </label>
              ) : null}
              <div className="overflow-x-auto rounded-md border border-line">
                <table className="w-full table-fixed text-sm max-sm:block sm:min-w-[44rem]">
                  <colgroup className="max-sm:hidden">
                    <col />
                    <col className="w-72" />
                    <col className="w-28" />
                    <col className="w-56" />
                  </colgroup>
                  <thead className="bg-inset text-left text-xs text-faint max-sm:hidden">
                    <tr>
                      <th className="px-3 py-2 font-medium">{t("Usuario")}</th>
                      <th className="px-3 py-2 font-medium">{t("Permiso")}</th>
                      <th className="px-3 py-2 text-right font-medium">{t("Usado")}</th>
                      <th className="px-3 py-2 text-right font-medium">{t("Su espacio aquí")}</th>
                    </tr>
                  </thead>
                  <tbody className="max-sm:block">
                    {state.members.map((member) => (
                      <tr
                        key={member.userId}
                        className="border-t border-line align-middle max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:first:border-t-0"
                      >
                        <td className="min-w-0 px-3 py-2 max-sm:w-full max-sm:pb-0">
                          <span className="block truncate text-fg">
                            {member.name || member.loginName}
                          </span>
                          {member.orgName ? (
                            <span className="block truncate text-xs text-faint">
                              {t("Por {0}", { 0: member.orgName })}
                            </span>
                          ) : member.loginName && member.name ? (
                            <span className="block truncate text-xs text-faint">
                              {member.loginName}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 max-sm:w-full">
                          {state.workspace && state.canManage && member.accessEditable ? (
                            <select
                              value={member.own ?? (state.orgAccess ? "org" : "none")}
                              aria-label={t("Permiso de {0}", {
                                0: member.name || member.loginName,
                              })}
                              onChange={(event) => {
                                const value = event.target.value;
                                const access =
                                  value === "read" || value === "edit" || value === "none"
                                    ? value
                                    : null;
                                void setWorkspaceAccess({
                                  data: { ...scope, userId: member.userId, access, replicate },
                                }).then((result) => {
                                  const failed = apply(result);
                                  if (failed) setError(failed);
                                });
                              }}
                              className="h-9 w-full rounded-md border border-line bg-inset px-2 text-sm text-fg"
                            >
                              {state.orgAccess ? (
                                <option value="org">
                                  {t("Como la organización ({0})", {
                                    0: t(ACCESS_LABEL[state.orgAccess]),
                                  })}
                                </option>
                              ) : null}
                              <option value="none">{t("Sin acceso")}</option>
                              <option value="read">{t("Solo lectura")}</option>
                              <option value="edit">{t("Puede editar")}</option>
                            </select>
                          ) : state.canManage && member.accessEditable && member.shareId ? (
                            <select
                              value={member.access}
                              aria-label={t("Permiso de {0}", {
                                0: member.name || member.loginName,
                              })}
                              onChange={(event) => {
                                const access = event.target.value as "read" | "edit" | "admin";
                                void setMemberAccess({
                                  data: {
                                    ...scope,
                                    userId: member.userId,
                                    memberShareId: member.shareId!,
                                    access,
                                  },
                                }).then((result) => {
                                  const failed = apply(result);
                                  if (failed) setError(failed);
                                });
                              }}
                              className="h-9 w-full rounded-md border border-line bg-inset px-2 text-sm text-fg"
                            >
                              <option value="read">{t("Solo lectura")}</option>
                              <option value="edit">{t("Puede editar")}</option>
                              <option value="admin">{t("Administrador")}</option>
                            </select>
                          ) : (
                            <span className="text-muted">
                              {t(
                                ACCESS_LABEL[
                                  state.workspace && member.exempt ? "admin" : member.access
                                ],
                              )}
                            </span>
                          )}
                          {state.workspace &&
                          state.canManage &&
                          member.accessEditable &&
                          member.access !== "none" ? (
                            <label className="mt-2 flex items-center gap-2 text-sm text-fg">
                              <input
                                type="checkbox"
                                checked={member.download ?? true}
                                aria-label={t("{0} puede descargar", {
                                  0: member.name || member.loginName,
                                })}
                                onChange={(event) =>
                                  setDownload(member.userId, event.target.checked)
                                }
                              />
                              {t("Puede descargar")}
                            </label>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 text-right text-muted tabular-nums max-sm:flex-1 max-sm:pt-0 max-sm:text-left">
                          {formatBytes(member.used)}
                          {member.limit
                            ? ` · ${Math.min(100, Math.round((member.used / member.limit) * 100))} %`
                            : ""}
                        </td>
                        <td className="px-3 py-2 max-sm:pt-0">
                          {member.exempt ? (
                            <span data-ui="space-exempt" className="block text-right text-muted">
                              {t("Sin tope (administrador)")}
                            </span>
                          ) : state.canManage ? (
                            <SizeField
                              value={member.limit}
                              label={t("Espacio de {0} aquí", {
                                0: member.name || member.loginName,
                              })}
                              onSave={async (bytes) =>
                                apply(
                                  await setMemberSpace({
                                    data: { ...scope, userId: member.userId, bytes },
                                  }),
                                )
                              }
                            />
                          ) : (
                            <span className="block text-right text-muted">
                              {member.limit === null ? t("Sin tope") : formatBytes(member.limit)}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
    </Modal>
  );
}
