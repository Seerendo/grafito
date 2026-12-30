import { ArrowLeft, ArrowLeftRight, Pencil } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import type { StockItem, StockPlace } from "@/domain/stock";
import { ItemForm, MoveForm } from "./forms";
import { Moves } from "./Moves";
import { LIST, PLAIN, PRIMARY } from "@/components/modules/text";
import { amount } from "./text";

/** One item: what there is of it in each place, and what moved it. */
export function ItemPage({
  item,
  places,
  may,
  seen,
  onBack,
  onChanged,
}: {
  item: StockItem;
  places: StockPlace[];
  may: { move: boolean; manage: boolean };
  seen: number;
  onBack: () => void;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState<"move" | "edit" | null>(null);
  const done = () => {
    setOpen(null);
    onChanged();
  };
  const low = item.minimum !== null && item.total < item.minimum;
  return (
    <div data-ui="stock-item" className="space-y-5">
      <button type="button" onClick={onBack} className={PLAIN}>
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t("Existencias")}
      </button>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-xs text-muted">{item.code}</p>
          <h2 className="font-serif text-2xl [overflow-wrap:anywhere]">{item.name}</h2>
          <p className={`text-sm tabular-nums ${low ? "text-danger" : "text-muted"}`}>
            {amount(item.total, item.unit)}
            {item.minimum === null
              ? ""
              : ` · ${t("Mínimo {0}", { 0: amount(item.minimum, item.unit) })}`}
            {item.archived ? ` · ${t("Archivado")}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {may.manage ? (
            <button type="button" onClick={() => setOpen("edit")} className={PLAIN}>
              <Pencil className="size-4" aria-hidden="true" />
              {t("Editar")}
            </button>
          ) : null}
          {may.move && !item.archived && places.some((place) => !place.archived) ? (
            <button type="button" onClick={() => setOpen("move")} className={PRIMARY}>
              <ArrowLeftRight className="size-4" aria-hidden="true" />
              {t("Movimiento")}
            </button>
          ) : null}
        </div>
      </div>
      {item.levels.length ? (
        <ul data-ui="stock-levels" className={LIST}>
          {places
            .filter((place) => item.levels.some((level) => level.placeId === place.id))
            .map((place) => (
              <li key={place.id} className="flex justify-between gap-4 px-4 py-3 text-sm">
                <span className="[overflow-wrap:anywhere]">{place.name}</span>
                <span className="shrink-0 tabular-nums">
                  {amount(
                    item.levels.find((level) => level.placeId === place.id)!.quantity,
                    item.unit,
                  )}
                </span>
              </li>
            ))}
        </ul>
      ) : null}
      <section className="space-y-2">
        <h3 className="text-sm font-medium">{t("Movimientos")}</h3>
        <Moves orgId={item.orgId} itemId={item.id} seen={seen} />
      </section>
      {open === "move" ? (
        <MoveForm item={item} places={places} onClose={() => setOpen(null)} onSaved={done} />
      ) : open === "edit" ? (
        <ItemForm orgId={item.orgId} item={item} onClose={() => setOpen(null)} onSaved={done} />
      ) : null}
    </div>
  );
}
