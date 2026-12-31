import { ArrowLeft, Plus } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { DataTable } from "@/components/modules/DataTable";
import { Bar, ListPage, Said } from "@/components/modules/ListPage";
import { Problem } from "@/components/modules/parts";
import { BAR, PLAIN, PRIMARY } from "@/components/modules/text";
import type { Column } from "@/components/modules/use-columns";
import { Pager } from "@/components/ui/Pager";
import { SearchField } from "@/components/ui/SearchField";
import { Sure } from "@/components/ui/Sure";
import {
  CATALOG_ABOUT,
  CATALOG_NAMES,
  CATALOG_WITHIN,
  CATALOGS,
  type CatalogItem,
  type CatalogKind,
} from "@/domain/clinic-agenda";
import { CODE_NAMES, type CodeSystem } from "@/domain/clinic-codes";
import { hasStandard, standardOf } from "@/domain/clinic-standards";
import { foldText } from "@/domain/search-text";
import { saveClinicCatalog } from "@/server/clinic-catalog.functions";
import { CatalogForm } from "./CatalogForm";
import { Codes } from "./Codes";
import type { InTab } from "./ClinicScreen";
import { Empty, NoMatch } from "./parts";
import { RequiredForm } from "./RequiredForm";
import { useCatalog } from "./use-catalog";

/** What a catalogue needs besides itself, to say what its lines are of. */
const withCatalog = (kind: CatalogKind): CatalogKind[] => {
  const parent = CATALOG_WITHIN[kind];
  return [
    kind,
    ...(parent ? withCatalog(parent) : []),
    ...(kind === "service" || kind === "professional" ? (["specialty"] as const) : []),
    ...(kind === "professional" ? (["service"] as const) : []),
  ];
};

/** What patients are asked for goes with them: it is not a list, and it is set up here too. */
const REQUIRED = "required";
type Listed = { id: CatalogKind | CodeSystem | typeof REQUIRED; name: string; about: string };
const LISTS: readonly Listed[] = [
  {
    id: REQUIRED,
    name: "Datos obligatorios del paciente",
    about: "Qué se exige al registrar a un paciente.",
  },
  ...CATALOGS.map((id) => ({ id, name: CATALOG_NAMES[id], about: CATALOG_ABOUT[id] })),
  { id: "icd10", name: CODE_NAMES.icd10, about: "La lista oficial para codificar diagnósticos." },
  { id: "loinc", name: CODE_NAMES.loinc, about: "La lista oficial de pruebas y mediciones." },
];
const isCodes = (id: Listed["id"]): id is CodeSystem => id === "icd10" || id === "loinc";
const LIST_COLUMNS: Column<Listed>[] = [
  { id: "name", name: "Catálogo", cell: (one) => t(one.name) },
  { id: "about", name: "Descripción", cell: (one) => t(one.about), long: true },
];

/** What is set up of a centre: every catalogue, and each one in its place. */
export function Catalogs(tab: InTab) {
  const { orgId, onTell, onChanged, seen } = tab;
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("");
  const [open, setOpen] = useState<Listed["id"] | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const { required, items, error } = useCatalog(orgId, seen, ["visit"]);
  const wanted = foldText(query.trim());
  const shown = LISTS.filter((one) => foldText(`${t(one.name)} ${t(one.about)}`).includes(wanted));
  const one = shown.find(({ id }) => id === picked);
  const back = useCallback(() => {
    setOpen(null);
    requestAnimationFrame(() =>
      box.current
        ?.querySelector<HTMLElement>('[aria-selected="true"]')
        ?.focus({ preventScroll: true }),
    );
  }, []);
  const enter = ({ id }: Listed) => {
    setPicked(id);
    setOpen(id);
  };
  return (
    <>
      {open === REQUIRED ? (
        items ? (
          <RequiredForm
            orgId={orgId}
            had={required}
            onBack={back}
            onSaved={() => {
              onChanged();
              back();
            }}
            onTell={onTell}
          />
        ) : (
          <Said>
            {error ? (
              <Problem>{error}</Problem>
            ) : (
              <p className="text-sm text-muted">{t("Cargando…")}</p>
            )}
          </Said>
        )
      ) : open && isCodes(open) ? (
        <Codes system={open} onBack={back} />
      ) : open ? (
        <Lines key={`${orgId} ${open}`} {...tab} kind={open} onBack={back} />
      ) : null}
      <div ref={box} className={open ? "hidden" : "h-full"}>
        <ListPage
          tools={
            <SearchField
              value={query}
              onChange={setQuery}
              placeholder={t("Buscar un catálogo")}
              className="h-11 min-w-52 flex-1"
            />
          }
          bar={<Bar chosen={one && t(one.name)} onOpen={() => one && enter(one)} />}
        >
          {shown.length ? (
            <DataTable
              name="clinic-catalogs"
              label={t("Catálogos")}
              columns={LIST_COLUMNS}
              rows={shown}
              keyOf={({ id }) => id}
              chosen={picked}
              onChoose={setPicked}
              onOpen={enter}
            />
          ) : (
            <NoMatch
              text={t("Ningún catálogo coincide con la búsqueda.")}
              onClear={() => setQuery("")}
            />
          )}
        </ListPage>
      </div>
    </>
  );
}

/** Of the parishes there are more than a thousand. */
const PAGE = 100;

/** What is in one catalogue. Nothing is lost: what is taken out stays where it was said. */
function Lines({
  orgId,
  seen,
  kind,
  onChanged,
  onTell,
  onBack,
}: InTab & { kind: CatalogKind; onBack: () => void }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState("");
  const [gone, setGone] = useState(false);
  const [open, setOpen] = useState<CatalogItem | "new" | null>(null);
  const [removing, setRemoving] = useState(false);
  const [failed, setFailed] = useState("");
  const catalog = useCatalog(orgId, seen, withCatalog(kind));
  const { items, error, find } = catalog;
  const wanted = foldText(query.trim());
  const nameOf = (id: string | undefined) => {
    const found = find(id);
    return found ? t(found.name) : "";
  };
  const shown = items?.filter(
    (one) =>
      one.kind === kind &&
      (gone || one.active) &&
      foldText(`${one.code} ${t(one.name)} ${nameOf(one.details.parentId)}`).includes(wanted),
  );
  const paged = shown?.slice(page * PAGE, (page + 1) * PAGE);
  const one = paged?.find((item) => item.id === picked);
  const within = CATALOG_WITHIN[kind];
  const columns: Column<CatalogItem>[] = [
    { id: "code", name: "Código", cell: (item) => item.code },
    { id: "name", name: "Nombre", cell: (item) => t(item.name), long: true },
    ...(hasStandard(kind)
      ? [
          {
            id: "standard",
            name: "Estándar",
            cell: (item: CatalogItem) => {
              const one = standardOf(kind, item.code);
              return one ? <span title={one.system}>{`${one.label} · ${one.name}`}</span> : "";
            },
            long: true as const,
          },
        ]
      : []),
    ...(within
      ? [
          {
            id: "parent",
            name: within === "province" ? "Provincia" : "Cantón",
            cell: (item: CatalogItem) => nameOf(item.details.parentId),
          },
        ]
      : []),
    ...(kind === "service" || kind === "professional"
      ? [
          {
            id: "specialty",
            name: "Especialidad",
            cell: (item: CatalogItem) => nameOf(item.details.specialtyId),
            long: true,
          },
        ]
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
    ...(gone
      ? [
          {
            id: "state",
            name: "Estado",
            cell: (item: CatalogItem) => (
              <span className={item.active ? "" : "text-faint"}>
                {item.active ? t("Activo") : t("Eliminado")}
              </span>
            ),
          },
        ]
      : []),
  ];
  const keep = async (active: boolean) => {
    const { id, code, name, details } = one!;
    const answer = await saveClinicCatalog({
      data: { id, orgId, kind, code, name, details, active },
    }).catch(() => null);
    setFailed(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
    if (answer?.ok) onChanged();
  };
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
      <div
        className={open ? "hidden" : "h-full"}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented || removing) return;
          event.preventDefault();
          onBack();
        }}
      >
        <ListPage
          tools={
            <>
              <button
                type="button"
                aria-label={t("Volver")}
                title={t("Volver")}
                autoFocus
                onClick={onBack}
                className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
              >
                <ArrowLeft className="size-5" aria-hidden="true" />
              </button>
              <h2 className="font-serif text-xl [overflow-wrap:anywhere]">
                {t(CATALOG_NAMES[kind])}
              </h2>
              <SearchField
                value={query}
                onChange={(text) => {
                  setQuery(text);
                  setPage(0);
                }}
                placeholder={t("Buscar en el catálogo")}
                className="h-11 min-w-52 flex-1"
              />
              <button
                type="button"
                aria-pressed={gone}
                onClick={() => {
                  setGone(!gone);
                  setPage(0);
                }}
                className={`${PLAIN} aria-pressed:border-accent aria-pressed:text-accent`}
              >
                {t("Ver eliminados")}
              </button>
              <button type="button" onClick={() => setOpen("new")} className={PRIMARY}>
                <Plus className="size-4" aria-hidden="true" />
                {t("Nuevo")}
              </button>
            </>
          }
          foot={
            shown && shown.length > PAGE ? (
              <div className="shrink-0 border-t border-line px-3 py-1">
                <Pager page={page} more={shown.length > (page + 1) * PAGE} onPage={setPage} />
              </div>
            ) : null
          }
          bar={
            <>
              <Bar chosen={one && t(one.name)} onOpen={() => one && setOpen(one)}>
                {one?.active ? (
                  <button type="button" onClick={() => setRemoving(true)} className={BAR}>
                    {t("Eliminar")}
                  </button>
                ) : (
                  <button type="button" onClick={() => void keep(true)} className={BAR}>
                    {t("Restaurar")}
                  </button>
                )}
              </Bar>
              {failed ? (
                <div className="border-b border-line px-3 py-2">
                  <Problem>{failed}</Problem>
                </div>
              ) : null}
            </>
          }
        >
          {error ? (
            <Said>
              <Problem>{error}</Problem>
            </Said>
          ) : !shown || !paged ? (
            <Said>
              <p className="text-sm text-muted">{t("Cargando…")}</p>
            </Said>
          ) : shown.length ? (
            <DataTable
              name="clinic-catalog"
              label={t(CATALOG_NAMES[kind])}
              columns={columns}
              rows={paged}
              keyOf={(item) => item.id}
              chosen={picked}
              onChoose={(id) => {
                setPicked(id);
                setFailed("");
              }}
              onOpen={setOpen}
            />
          ) : wanted ? (
            <NoMatch text={t("Nada coincide con la búsqueda.")} onClear={() => setQuery("")} />
          ) : (
            <Empty text={t("Todavía no hay nada aquí.")} />
          )}
        </ListPage>
      </div>
      {removing && one ? (
        <Sure
          title={t("¿Eliminar «{0}»?", { 0: t(one.name) })}
          text={t(
            "Ya no se podrá elegir. Lo que lo tiene lo conserva, y se puede restaurar cuando quieras.",
          )}
          action={t("Eliminar")}
          onClose={() => setRemoving(false)}
          onYes={async () => {
            await keep(false);
            setRemoving(false);
          }}
        />
      ) : null}
    </>
  );
}
