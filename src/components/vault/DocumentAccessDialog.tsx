import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import type { OwnLevel } from "@/domain/workspace-view";
import {
  documentAccess,
  followFolderAccess,
  setDocumentOrgAccess,
  setDocumentPersonAccess,
  type DocumentAccessState,
} from "@/server/document-access.functions";

const LABEL: Record<OwnLevel, string> = {
  none: "Sin acceso",
  read: "Solo lectura",
  edit: "Puede editar",
};
const label = (level: OwnLevel | null) => t(LABEL[level ?? "none"]);
const levelOf = (value: string): OwnLevel | null =>
  value === "none" || value === "read" || value === "edit" ? value : null;

const SELECT = "h-9 rounded-md border border-line bg-inset px-2 text-sm text-fg";

function Levels() {
  return (
    <>
      <option value="none">{t(LABEL.none)}</option>
      <option value="read">{t(LABEL.read)}</option>
      <option value="edit">{t(LABEL.edit)}</option>
    </>
  );
}

/**
 * Permissions of one document of a workspace: what each person has in it, whether that comes
 * from its folder or was given here, and the way back to the folder's.
 */
export function DocumentAccessDialog({
  docId,
  shareId,
  onClose,
}: {
  docId: string;
  shareId: string;
  onClose: () => void;
}) {
  const [state, setState] = useState<DocumentAccessState | null>(null);
  const [error, setError] = useState("");
  const scope = { docId, shareId };

  const take = (
    answer: Promise<({ ok: true } & DocumentAccessState) | { ok: false; error: string }>,
  ) =>
    answer
      .catch(() => ({ ok: false as const, error: "No se pudo guardar." }))
      .then((result) => {
        setError(result.ok ? "" : result.error);
        if (result.ok) setState(result);
      });

  useEffect(() => {
    void take(documentAccess({ data: { docId, shareId } }));
  }, [docId, shareId]);

  const own =
    state !== null && (state.orgAccess !== null || state.members.some((member) => member.own));

  return (
    <Modal title={t("Espacio y permisos")} onClose={onClose} wide>
      {error ? <p className="mb-3 text-sm text-danger">{t(error)}</p> : null}
      {!state ? (
        error ? null : (
          <p className="text-sm text-faint">{t("Cargando…")}</p>
        )
      ) : (
        <div data-ui="document-access" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm text-fg">{state.title}</p>
              <p className="truncate text-xs text-faint">
                {own
                  ? t("Permisos propios")
                  : t("Permisos de la carpeta «{0}»", { 0: state.folder })}
              </p>
            </div>
            {own ? (
              <button
                type="button"
                data-ui="follow-folder"
                onClick={() => void take(followFolderAccess({ data: scope }))}
                className="h-9 rounded-md border border-line px-3 text-sm text-fg hover:bg-elevated"
              >
                {t("Volver a los permisos de la carpeta")}
              </button>
            ) : null}
          </div>
          <label className="flex items-center justify-between gap-3 text-sm text-fg max-sm:flex-col max-sm:items-stretch max-sm:gap-1">
            <span>{t("Toda la organización")}</span>
            <select
              data-ui="org-access"
              value={state.orgAccess ?? "folder"}
              aria-label={t("Permiso de toda la organización")}
              onChange={(event) =>
                void take(
                  setDocumentOrgAccess({
                    data: { ...scope, access: levelOf(event.target.value) },
                  }),
                )
              }
              className={`${SELECT} w-72 max-sm:w-full`}
            >
              <option value="folder">
                {t("Como la carpeta ({0})", {
                  0: state.folderOrgAccess
                    ? label(state.folderOrgAccess)
                    : t("Persona por persona"),
                })}
              </option>
              <Levels />
            </select>
          </label>
          <div className="rounded-md border border-line">
            <table className="w-full table-fixed text-sm max-sm:block">
              <colgroup className="max-sm:hidden">
                <col />
                <col className="w-72" />
                <col className="w-44" />
              </colgroup>
              <thead className="bg-inset text-left text-xs text-faint max-sm:hidden">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("Usuario")}</th>
                  <th className="px-3 py-2 font-medium">{t("Permiso")}</th>
                  <th className="px-3 py-2 font-medium">{t("Viene de")}</th>
                </tr>
              </thead>
              <tbody className="max-sm:block">
                {state.members.map((member) => {
                  const name = member.name || member.loginName;
                  return (
                    <tr
                      key={member.userId}
                      data-own={member.own !== null && !member.admin}
                      className="border-t border-line align-middle max-sm:block max-sm:first:border-t-0"
                    >
                      <td className="min-w-0 px-3 py-2 max-sm:block max-sm:pb-0">
                        <span className="block truncate text-fg">{name}</span>
                        {member.loginName && member.name ? (
                          <span className="block truncate text-xs text-faint">
                            {member.loginName}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 max-sm:block max-sm:pb-1">
                        {member.admin ? (
                          <span className="text-muted">{t("Administrador")}</span>
                        ) : (
                          <select
                            value={member.own ?? "inherited"}
                            aria-label={t("Permiso de {0}", { 0: name })}
                            onChange={(event) =>
                              void take(
                                setDocumentPersonAccess({
                                  data: {
                                    ...scope,
                                    userId: member.userId,
                                    access: levelOf(event.target.value),
                                  },
                                }),
                              )
                            }
                            className={`${SELECT} w-full`}
                          >
                            <option value="inherited">
                              {t(
                                state.orgAccess
                                  ? "Como la organización ({0})"
                                  : "Como la carpeta ({0})",
                                { 0: label(member.inherited) },
                              )}
                            </option>
                            <Levels />
                          </select>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs text-muted max-sm:block max-sm:pt-0">
                        {member.admin
                          ? t("El espacio de trabajo")
                          : member.own || state.orgAccess
                            ? t("Este documento")
                            : t("La carpeta")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
