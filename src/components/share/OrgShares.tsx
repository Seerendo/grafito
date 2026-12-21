import { Building2, FileText, FolderOpen } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { givableAccess, type MemberAccess } from "@/domain/share";
import { orgShareMemberList, orgSharesToManage, setOrgShareAccess } from "@/server/share.functions";

type OrgShare = Awaited<ReturnType<typeof orgSharesToManage>>[number];
type MemberList = NonNullable<Awaited<ReturnType<typeof orgShareMemberList>>>;

const LEVEL: Record<MemberAccess, string> = {
  none: "Sin acceso",
  read: "Solo lectura",
  edit: "Puede editar",
  admin: "Administrador",
};

/**
 * What was shared with the organizations the person administers, for them to give each of its
 * people as much of it as they should have, never more than the organization was given.
 * Nothing shows for whoever administers none.
 */
export function OrgSharesSection() {
  const [items, setItems] = useState<OrgShare[]>([]);
  const [open, setOpen] = useState<OrgShare | null>(null);
  const load = useCallback(() => {
    void orgSharesToManage()
      .then(setItems)
      .catch(() => setItems([]));
  }, []);
  useEffect(load, [load]);
  if (items.length === 0) return null;
  return (
    <section className="mt-10" data-ui="org-shares">
      <h2 className="font-serif text-xl tracking-tight">
        {t("Compartido con tus organizaciones")}
      </h2>
      <p className="mt-1 text-sm text-muted">
        {t("Reparte entre su gente lo que se compartió con la organización.")}
      </p>
      <ul className="mt-4 overflow-hidden rounded-lg border border-line bg-surface">
        {items.map((item) => {
          const Icon = item.kind === "portfolio" ? FolderOpen : FileText;
          return (
            <li
              key={`${item.shareId}:${item.orgId}`}
              className="flex min-h-14 items-center gap-3 border-b border-line px-4 py-3 last:border-b-0"
            >
              <Icon className="size-4 shrink-0 text-faint" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{item.title || t("Sin título")}</span>
                <span className="block text-xs text-muted">
                  {item.orgName} · {t(LEVEL[item.access])} {t("· de")} {item.ownerName}
                </span>
              </span>
              <button
                type="button"
                data-ui="org-share-manage"
                onClick={() => setOpen(item)}
                className="h-9 shrink-0 rounded-md border border-line px-3 text-sm hover:bg-elevated"
              >
                {t("Repartir permisos")}
              </button>
            </li>
          );
        })}
      </ul>
      {open ? (
        <OrgShareDialog
          item={open}
          onClose={() => {
            setOpen(null);
            load();
          }}
        />
      ) : null}
    </section>
  );
}

function OrgShareDialog({ item, onClose }: { item: OrgShare; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [list, setList] = useState<MemberList | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    void orgShareMemberList({ data: { shareId: item.shareId, orgId: item.orgId, query } })
      .then((next) => {
        if (next) setList(next);
        else setError(t("Eso ya no está compartido con esa organización."));
      })
      .catch(() => setError(t("No se pudo leer.")));
  }, [item.shareId, item.orgId, query]);
  useEffect(load, [load]);

  const grant = list?.grant ?? item;
  const levels = givableAccess(grant.access);

  const save = async (userId: string | null, access: MemberAccess | null) => {
    setBusy(true);
    setError("");
    try {
      const result = await setOrgShareAccess({
        data: { shareId: item.shareId, orgId: item.orgId, userId, access },
      });
      if (!result.ok) setError(result.error);
      load();
    } catch {
      setError(t("No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t("Repartir «{0}»", { 0: item.title })} onClose={onClose}>
      <p className="flex items-center gap-2 text-sm text-muted">
        <Building2 className="size-4 shrink-0 text-faint" />
        {t("{0} recibió: {1}. Nadie de ella puede tener más.", {
          0: item.orgName,
          1: t(LEVEL[grant.access]),
        })}
      </p>
      <label className="mt-4 flex items-center gap-3 text-sm">
        <span className="min-w-0 flex-1">{t("Toda la organización")}</span>
        <LevelSelect
          label={t("Toda la organización")}
          value={grant.memberAccess}
          inherited={t("Lo recibido ({0})", { 0: t(LEVEL[grant.access]) })}
          levels={levels}
          disabled={busy}
          onChange={(access) => void save(null, access)}
        />
      </label>
      <div className="mt-4">
        <SearchField value={query} onChange={setQuery} placeholder={t("Buscar persona")} />
      </div>
      <ul
        className="mt-2 max-h-72 overflow-y-auto rounded-md border border-line"
        data-ui="org-share-people"
      >
        {list === null ? <li className="px-3 py-3 text-sm text-muted">{t("Cargando…")}</li> : null}
        {list?.people.length === 0 ? (
          <li className="px-3 py-3 text-sm text-muted">{t("Nadie coincide.")}</li>
        ) : null}
        {list?.people.map((person) => (
          <li
            key={person.userId}
            className="flex min-h-11 items-center gap-3 border-b border-line px-3 last:border-b-0"
          >
            <span className="min-w-0 flex-1 truncate text-sm">
              {person.name}
              {person.loginName ? (
                <span className="ml-2 text-xs text-faint">{person.loginName}</span>
              ) : null}
            </span>
            <LevelSelect
              label={t("Permiso de {0}", { 0: person.name })}
              value={person.own}
              inherited={t("Como la organización ({0})", {
                0: t(LEVEL[grant.memberAccess ?? grant.access]),
              })}
              levels={levels}
              disabled={busy}
              onChange={(access) => void save(person.userId, access)}
            />
          </li>
        ))}
      </ul>
      {list?.more ? (
        <p className="mt-2 text-xs text-muted">{t("Hay más: busca por nombre.")}</p>
      ) : null}
      {error ? <p className="mt-3 text-sm text-danger">{t(error)}</p> : null}
      <div className="mt-4 flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated hover:text-fg"
        >
          {t("Cerrar")}
        </button>
      </div>
    </Modal>
  );
}

function LevelSelect({
  label,
  value,
  inherited,
  levels,
  disabled,
  onChange,
}: {
  label: string;
  value: MemberAccess | null;
  inherited: string;
  levels: MemberAccess[];
  disabled: boolean;
  onChange: (access: MemberAccess | null) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value ?? ""}
      disabled={disabled}
      onChange={(event) =>
        onChange(event.target.value === "" ? null : (event.target.value as MemberAccess))
      }
      className="h-9 shrink-0 rounded-md border border-line bg-inset px-2 text-sm"
    >
      <option value="">{inherited}</option>
      {levels.map((level) => (
        <option key={level} value={level}>
          {t(LEVEL[level])}
        </option>
      ))}
    </select>
  );
}
