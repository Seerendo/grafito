import { Building2, ChevronsUpDown } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { FIELD } from "@/app/projects/look";
import { Chooser } from "@/components/ui/Chooser";
import { orgTree, rooted, treeRows, type Org } from "@/domain/orgs";

/** Choosing an organization: as the tree they are, looked for by name, with where each one is. */
export function OrgField({
  orgs,
  value,
  onChange,
}: {
  /** Null while they come. */
  orgs: readonly Org[] | null;
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const tree = useMemo(() => orgTree(rooted(orgs ?? [])), [orgs]);
  const depths = useMemo(
    () => new Map(treeRows(tree).map((row) => [row.row.id, row.depth])),
    [tree],
  );
  const above = (path: string) => path.split(" › ").slice(0, -1).join(" › ");
  const chosen = tree.find((org) => org.id === value);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  // With only one there is nothing to choose.
  const single = orgs?.length === 1;
  return (
    <>
      <button
        ref={button}
        type="button"
        data-ui="org-field"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${t("Organización")}: ${chosen?.name ?? t("Elegir…")}`}
        disabled={!orgs?.length || single}
        onClick={() => setOpen(!open)}
        className={`${FIELD} flex h-auto min-h-11 items-center gap-3 py-1.5 text-left disabled:cursor-default`}
      >
        <Building2 aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <span className="grid min-w-0 flex-1">
          <span className="truncate">{chosen?.name ?? (orgs ? t("Elegir…") : t("Cargando…"))}</span>
          {chosen && above(chosen.path) ? (
            <span className="truncate text-xs text-muted">{above(chosen.path)}</span>
          ) : null}
        </span>
        {single ? null : (
          <ChevronsUpDown aria-hidden="true" className="size-4 shrink-0 text-muted" />
        )}
      </button>
      {open ? (
        <Chooser
          label={t("Organización")}
          choices={tree.map((org) => ({
            id: org.id,
            name: org.name,
            hint: above(org.path),
            depth: depths.get(org.id),
          }))}
          value={value}
          anchor={() => button.current}
          onPick={(id) => {
            onChange(id);
            close();
          }}
          onClose={close}
        />
      ) : null}
    </>
  );
}
