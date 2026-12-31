import { Plus } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import { DataTable } from "@/components/modules/DataTable";
import { Bar, ListPage, Said } from "@/components/modules/ListPage";
import { Problem } from "@/components/modules/parts";
import { PRIMARY } from "@/components/modules/text";
import type { Column } from "@/components/modules/use-columns";
import { SearchField } from "@/components/ui/SearchField";
import {
  CATALOG_NAMES,
  CATALOGS,
  type CatalogItem,
  type CatalogKind,
} from "@/domain/clinic-agenda";
import { foldText } from "@/domain/search-text";
import { CatalogForm } from "./CatalogForm";
import type { InTab } from "./ClinicScreen";
import { Empty } from "./parts";
import { useCatalog } from "./use-catalog";

/** What is set up of a centre: everything that is chosen in the rest. */
export function Catalogs({ orgId, seen, onChanged, onTell }: InTab) {
  const [kind, setKind] = useState<CatalogKind>("service");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("");
  const [open, setOpen] = useState<CatalogItem | "new" | null>(null);
  const catalog = useCatalog(orgId, seen);
  const { items, error, find } = catalog;
  const wanted = foldText(query.trim());
  const shown = items?.filter(
    (one) => one.kind === kind && foldText(`${one.code} ${t(one.name)}`).includes(wanted),
  );
  const one = shown?.find((item) => item.id === picked);
  const specialty = (item: CatalogItem) => {
    const found = find(item.details.specialtyId);
    return found ? t(found.name) : "";
  };
  const columns: Column<CatalogItem>[] = [
    { id: "code", name: "Código", cell: (item) => item.code },
    { id: "name", name: "Nombre", cell: (item) => t(item.name), long: true },
    ...(kind === "service" || kind === "professional"
      ? [{ id: "specialty", name: "Especialidad", cell: specialty, long: true }]
      : []),
    ...(kind === "visit"
      ? [
          {
            id: "minutes",
            name: "Duración",
            cell: (item: CatalogItem) => t("{0} min", { 0: item.details.minutes ?? 30 }),
          },
        ]
      : []),
    {
      id: "state",
      name: "Estado",
      cell: (item) => (
        <span className={item.active ? "" : "text-faint"}>
          {item.active ? t("Activo") : t("Inactivo")}
        </span>
      ),
    },
  ];
  return (
    <>
      {open ? (
        <CatalogForm
          orgId={orgId}
          kind={kind}
          catalog={catalog}
          {...(open === "new" ? {} : { item: open })}
          onTell={onTell}
          onBack={() => setOpen(null)}
          onSaved={(item) => {
            setOpen(null);
            setPicked(item.id);
            onChanged();
          }}
        />
      ) : null}
      <div className={open ? "hidden" : "h-full"}>
        <ListPage
          tools={
            <>
              <div
                role="group"
                aria-label={t("Catálogo")}
                className="flex max-w-full overflow-x-auto rounded-md border border-line bg-inset p-1"
              >
                {CATALOGS.map((id) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={kind === id}
                    onClick={() => {
                      setKind(id);
                      setPicked("");
                    }}
                    className="h-9 shrink-0 rounded px-3 text-sm text-muted hover:text-fg aria-pressed:bg-accent aria-pressed:text-accent-fg"
                  >
                    {t(CATALOG_NAMES[id])}
                  </button>
                ))}
              </div>
              <SearchField
                value={query}
                onChange={setQuery}
                placeholder={t("Buscar en el catálogo")}
                className="h-11 min-w-52 flex-1"
              />
              <button type="button" onClick={() => setOpen("new")} className={PRIMARY}>
                <Plus className="size-4" aria-hidden="true" />
                {t("Nuevo")}
              </button>
            </>
          }
          bar={<Bar chosen={one && t(one.name)} onOpen={() => one && setOpen(one)} />}
        >
          {error ? (
            <Said>
              <Problem>{error}</Problem>
            </Said>
          ) : !shown ? (
            <Said>
              <p className="text-sm text-muted">{t("Cargando…")}</p>
            </Said>
          ) : shown.length ? (
            <DataTable
              name="clinic-catalog"
              label={t(CATALOG_NAMES[kind])}
              columns={columns}
              rows={shown}
              keyOf={(item) => item.id}
              chosen={picked}
              onChoose={setPicked}
              onOpen={setOpen}
            />
          ) : (
            <Empty text={wanted ? t("No hay ninguno.") : t("Todavía no hay nada aquí.")} />
          )}
        </ListPage>
      </div>
    </>
  );
}
