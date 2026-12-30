import { Building2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { orgTree, type Org } from "@/domain/orgs";
import { pluginOrgs, setPluginReach } from "@/server/admin.functions";
import type { Reach } from "@/server/module-reach";

const reachText = ({ some, orgIds }: Reach) =>
  !some
    ? t("Todas las organizaciones")
    : orgIds.length === 1
      ? t("1 organización")
      : orgIds.length
        ? t("{0} organizaciones", { 0: orgIds.length })
        : t("Ninguna organización");

/** Which organizations have an extension: all, or those chosen and the ones below them. */
export function PluginReach({
  id,
  name,
  reach,
  onSaved,
}: {
  id: string;
  name: string;
  reach: Reach;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        data-ui="extension-reach"
        onClick={() => setOpen(true)}
        className={`inline-flex min-h-8 items-center gap-1.5 text-xs hover:text-fg ${reach.some && !reach.orgIds.length ? "text-danger" : "text-muted"}`}
      >
        <Building2 className="size-3.5" aria-hidden="true" />
        {reachText(reach)}
      </button>
      {open ? (
        <ReachDialog
          id={id}
          name={name}
          reach={reach}
          onClose={() => setOpen(false)}
          onSaved={onSaved}
        />
      ) : null}
    </>
  );
}

function ReachDialog({
  id,
  name,
  reach,
  onClose,
  onSaved,
}: {
  id: string;
  name: string;
  reach: Reach;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [orgs, setOrgs] = useState<Org[] | null>(null);
  const [some, setSome] = useState(reach.some);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(reach.orgIds));
  const [withoutOrg, setWithoutOrg] = useState(reach.withoutOrg);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void pluginOrgs()
      .then((answer) =>
        answer ? setOrgs(answer) : setError(t("No se pudieron leer las organizaciones.")),
      )
      .catch(() => setError(t("No se pudieron leer las organizaciones.")));
  }, []);
  const tree = useMemo(() => orgTree(orgs ?? []), [orgs]);
  const needle = query.trim().toLowerCase();
  const shown = tree.filter((org) => !needle || org.path.toLowerCase().includes(needle));
  const parents = useMemo(() => new Map((orgs ?? []).map((org) => [org.id, org.parentId])), [orgs]);
  /** One above it is chosen, and so it has it too. */
  const above = (orgId: string): boolean => {
    const seen = new Set<string>();
    for (let at = parents.get(orgId); at && !seen.has(at); at = parents.get(at)) {
      if (chosen.has(at)) return true;
      seen.add(at);
    }
    return false;
  };
  const toggle = (orgId: string, on: boolean) =>
    setChosen((before) => {
      const after = new Set(before);
      if (on) after.add(orgId);
      else after.delete(orgId);
      return after;
    });
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await setPluginReach({
        data: { id, some, orgIds: some ? [...chosen] : [], withoutOrg },
      });
      if (!result.ok) return setError(result.error);
      onSaved();
      onClose();
    } catch {
      setError(t("No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={name} onClose={onClose}>
      <div data-ui="reach-dialog" className="space-y-4">
        <fieldset className="space-y-1">
          <legend className="sr-only">{t("Organizaciones")}</legend>
          {[false, true].map((value) => (
            <label
              key={String(value)}
              className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 text-sm hover:bg-elevated"
            >
              <input
                type="radio"
                name="reach"
                checked={some === value}
                onChange={() => setSome(value)}
              />
              {value ? t("Solo algunas organizaciones") : t("Todas las organizaciones")}
            </label>
          ))}
        </fieldset>
        {some ? (
          <>
            <div className="flex">
              <SearchField
                value={query}
                onChange={setQuery}
                placeholder={t("Buscar organización")}
              />
            </div>
            <ul className="max-h-72 overflow-y-auto">
              {!orgs && !error ? (
                <li className="px-2 py-2 text-sm text-muted">{t("Cargando…")}</li>
              ) : null}
              {orgs && !shown.length ? (
                <li className="px-2 py-2 text-sm text-muted">
                  {t("Ninguna organización coincide.")}
                </li>
              ) : null}
              {shown.map((org) => {
                const inherits = above(org.id);
                return (
                  <li key={org.id}>
                    <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 text-sm hover:bg-elevated">
                      <input
                        type="checkbox"
                        checked={inherits || chosen.has(org.id)}
                        disabled={inherits}
                        onChange={(event) => toggle(org.id, event.target.checked)}
                      />
                      <span className="min-w-0 flex-1 truncate" title={org.path}>
                        {org.path}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border-t border-line px-2 text-sm">
              <input
                type="checkbox"
                checked={withoutOrg}
                onChange={(event) => setWithoutOrg(event.target.checked)}
              />
              {t("Personas sin organización")}
            </label>
          </>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated"
          >
            {t("Cancelar")}
          </button>
          <button
            type="button"
            disabled={busy || (some && !orgs)}
            onClick={() => void save()}
            className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
          >
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
