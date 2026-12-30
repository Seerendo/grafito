import { Boxes, Pencil, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { useWindowRefresh, useWindowView } from "@/app/window-context";
import { WindowScreen } from "@/components/chrome/WindowScreen";
import { NotRead } from "@/components/ui/NotRead";
import { Pager } from "@/components/ui/Pager";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import type { StockItem, StockOrg, StockPlace } from "@/domain/stock";
import { stockItem, stockItems, stockPlaces, stockReach } from "@/server/stock.functions";
import { ItemForm, PlaceForm } from "./forms";
import { ItemPage } from "./ItemPage";
import { Moves } from "./Moves";
import { Problem } from "@/components/modules/parts";
import { LIST, PLAIN, PRIMARY } from "@/components/modules/text";
import { amount } from "./text";

type Reach = { orgs: StockOrg[]; may: { move: boolean; manage: boolean } };
const TABS = [
  ["items", "Existencias"],
  ["moves", "Movimientos"],
  ["places", "Almacenes"],
] as const;
type Tab = (typeof TABS)[number][0];

/** The window of the stock: that of one organization at a time. */
export function StockScreen() {
  const [view, setView] = useWindowView("module");
  const wanted = view?.id === "stock" ? view.place : undefined;
  const [reach, setReach] = useState<Reach | null>(null);
  const [error, setError] = useState("");
  const [orgId, setOrgId] = useState("");
  const [places, setPlaces] = useState<StockPlace[] | null>(null);
  const [item, setItem] = useState<StockItem | null>(null);
  const [tab, setTab] = useState<Tab>("items");
  /** What was changed or asked again: every list reads itself. */
  const [seen, setSeen] = useState(0);
  const again = useCallback(() => setSeen((count) => count + 1), []);
  useWindowRefresh(again);

  useEffect(() => {
    let on = true;
    void stockReach({ data: {} })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
        if (!answer?.ok) return;
        setReach(answer);
        setOrgId((had) =>
          answer.orgs.some((org) => org.id === had) ? had : (answer.orgs[0]?.id ?? ""),
        );
      });
    return () => {
      on = false;
    };
  }, [seen]);

  // What a notice or an address asks for.
  useEffect(() => {
    if (!wanted) return setItem(null);
    let on = true;
    void stockItem({ data: { id: wanted } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        if (!answer?.ok) {
          setItem(null);
          setError(answer?.error ?? "No se pudo completar.");
          return;
        }
        setError("");
        setItem(answer.item);
        setOrgId(answer.item.orgId);
      });
    return () => {
      on = false;
    };
  }, [wanted, seen]);

  useEffect(() => {
    if (!orgId) return;
    let on = true;
    void stockPlaces({ data: { orgId } })
      .catch(() => null)
      .then((answer) => {
        if (on) setPlaces(answer?.ok ? answer.places : null);
      });
    return () => {
      on = false;
    };
  }, [orgId, seen]);

  const show = (place?: string) =>
    setView({ kind: "module", id: "stock", ...(place ? { place } : {}) });
  const org = reach?.orgs.find((one) => one.id === orgId);
  return (
    <WindowScreen>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 @3xl:p-6">
        <div className="mx-auto max-w-5xl space-y-4">
          <Problem>{error ? t(error) : ""}</Problem>
          {!reach ? (
            error ? null : (
              <p className="text-sm text-muted">{t("Cargando…")}</p>
            )
          ) : !org ? (
            <Empty text={t("No perteneces a ninguna organización con inventario.")} />
          ) : item && wanted ? (
            <ItemPage
              key={item.id}
              item={item}
              places={places ?? []}
              may={reach.may}
              seen={seen}
              onBack={() => show()}
              onChanged={again}
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <nav aria-label={t("Inventario")} className="flex flex-1 flex-wrap gap-1">
                  {TABS.map(([id, name]) => (
                    <button
                      key={id}
                      type="button"
                      aria-current={tab === id ? "page" : undefined}
                      onClick={() => setTab(id)}
                      className={`h-11 rounded-md px-4 text-sm ${tab === id ? "bg-elevated text-fg" : "text-muted hover:text-fg"}`}
                    >
                      {t(name)}
                    </button>
                  ))}
                </nav>
                {reach.orgs.length > 1 ? (
                  <Select
                    label={t("Organización")}
                    value={orgId}
                    onChange={(next) => {
                      setPlaces(null);
                      setOrgId(next);
                    }}
                    className="w-full text-sm @lg:w-60"
                  >
                    {reach.orgs.map((one) => (
                      <option key={one.id} value={one.id}>
                        {one.name}
                      </option>
                    ))}
                  </Select>
                ) : null}
              </div>
              {tab === "items" ? (
                <Items
                  key={orgId}
                  orgId={orgId}
                  places={places ?? []}
                  manages={reach.may.manage}
                  seen={seen}
                  onOpen={show}
                  onChanged={again}
                />
              ) : tab === "moves" ? (
                <Moves key={orgId} orgId={orgId} seen={seen} />
              ) : (
                <Places
                  orgId={orgId}
                  places={places}
                  manages={reach.may.manage}
                  onChanged={again}
                />
              )}
            </>
          )}
        </div>
      </div>
    </WindowScreen>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="grid justify-items-center gap-3 rounded-xl border border-dashed border-line p-10 text-center">
      <Boxes aria-hidden="true" className="size-9 text-faint" />
      <p className="max-w-md text-sm text-muted">{text}</p>
    </div>
  );
}

function Items({
  orgId,
  places,
  manages,
  seen,
  onOpen,
  onChanged,
}: {
  orgId: string;
  places: StockPlace[];
  manages: boolean;
  seen: number;
  onOpen: (id: string) => void;
  onChanged: () => void;
}) {
  const [query, setQuery] = useState("");
  const [placeId, setPlaceId] = useState("");
  const [which, setWhich] = useState<"all" | "low" | "archived">("all");
  const [page, setPage] = useState(0);
  const [found, setFound] = useState<{ items: StockItem[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [making, setMaking] = useState(false);
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    const answer = await stockItems({
      data: {
        orgId,
        query,
        ...(placeId ? { placeId } : {}),
        low: which === "low",
        archived: which === "archived",
        page,
      },
    }).catch(() => null);
    if (mine !== turn.current) return;
    setFailed(!answer?.ok);
    if (answer?.ok) setFound(answer);
  }, [orgId, query, placeId, which, page]);
  useEffect(() => {
    // While somebody writes, only the last one is asked for.
    const wait = setTimeout(() => void load(), query ? 250 : 0);
    return () => clearTimeout(wait);
  }, [load, query, seen]);
  const first =
    <T,>(change: (value: T) => void) =>
    (value: T) => {
      setPage(0);
      change(value);
    };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <SearchField
          value={query}
          onChange={first(setQuery)}
          placeholder={t("Buscar artículo")}
          className="h-11 min-w-52 flex-1"
        />
        <Select
          label={t("Almacén")}
          value={placeId}
          onChange={first(setPlaceId)}
          className="w-full text-sm @lg:w-48"
        >
          <option value="">{t("Todos los almacenes")}</option>
          {places.map((place) => (
            <option key={place.id} value={place.id}>
              {place.name}
            </option>
          ))}
        </Select>
        <Select
          label={t("Qué artículos ver")}
          value={which}
          onChange={first((value: string) => setWhich(value as typeof which))}
          className="w-full text-sm @lg:w-44"
        >
          <option value="all">{t("Todos")}</option>
          <option value="low">{t("Bajo mínimo")}</option>
          <option value="archived">{t("Archivados")}</option>
        </Select>
        {manages ? (
          <button type="button" onClick={() => setMaking(true)} className={PRIMARY}>
            <Plus className="size-4" aria-hidden="true" />
            {t("Nuevo artículo")}
          </button>
        ) : null}
      </div>
      {failed ? (
        <NotRead onRetry={() => void load()} />
      ) : !found ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : found.items.length ? (
        <ul data-ui="stock-items" className={LIST}>
          {found.items.map((item) => {
            const shown = placeId
              ? (item.levels.find((level) => level.placeId === placeId)?.quantity ?? 0)
              : item.total;
            const low = item.minimum !== null && item.total < item.minimum;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => onOpen(item.id)}
                  className="flex w-full items-center gap-4 px-4 py-3 text-left text-sm hover:bg-elevated"
                >
                  <span className="w-24 shrink-0 truncate font-mono text-xs text-muted">
                    {item.code}
                  </span>
                  <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">
                    {item.name}
                  </span>
                  <span className={`shrink-0 text-right tabular-nums ${low ? "text-danger" : ""}`}>
                    {amount(shown, item.unit)}
                    {low ? <span className="block text-xs">{t("Bajo mínimo")}</span> : null}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty
          text={
            query || placeId || which !== "all"
              ? t("No hay ninguno.")
              : t("Todavía no hay artículos.")
          }
        />
      )}
      <Pager page={page} more={found?.more ?? false} onPage={setPage} />
      {making ? (
        <ItemForm
          orgId={orgId}
          onClose={() => setMaking(false)}
          onSaved={() => {
            setMaking(false);
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}

function Places({
  orgId,
  places,
  manages,
  onChanged,
}: {
  orgId: string;
  places: StockPlace[] | null;
  manages: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState<StockPlace | "new" | null>(null);
  return (
    <div className="space-y-4">
      {manages ? (
        <div className="flex justify-end">
          <button type="button" onClick={() => setOpen("new")} className={PRIMARY}>
            <Plus className="size-4" aria-hidden="true" />
            {t("Nuevo almacén")}
          </button>
        </div>
      ) : null}
      {!places ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : places.length ? (
        <ul data-ui="stock-places" className={LIST}>
          {places.map((place) => (
            <li key={place.id} className="flex items-center gap-4 px-4 py-2 text-sm">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {place.name}
                {place.archived ? (
                  <span className="ml-2 text-xs text-faint">{t("Archivado")}</span>
                ) : null}
              </span>
              {manages ? (
                <button
                  type="button"
                  aria-label={t("Editar {0}", { 0: place.name })}
                  title={t("Editar")}
                  onClick={() => setOpen(place)}
                  className={`${PLAIN} w-11 border-0 px-0`}
                >
                  <Pencil className="size-4" aria-hidden="true" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <Empty text={t("Todavía no hay almacenes.")} />
      )}
      {open ? (
        <PlaceForm
          orgId={orgId}
          {...(open === "new" ? {} : { place: open })}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}
