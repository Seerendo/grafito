import { t } from "@/app/i18n";
import type { ContextItem } from "@/components/ui/ContextMenu";
import type { AppItem, AppPage } from "@/domain/vault/app";
import { uuid } from "@/lib/uuid";

/** What was copied of an application, to paste it in another page or another application. */
let copied: AppItem | null = null;
export const copiedItem = () => copied;
export const copyItem = (item: AppItem) => {
  copied = item;
};

/** The same component as another one: on a canvas, a step below so it is seen. */
export function twin(item: AppItem, step = 2): AppItem {
  const id = uuid();
  const spot = item.spot && { ...item.spot, x: item.spot.x + step, y: item.spot.y + step };
  const next = { ...item, id, ...(spot ? { spot } : {}) };
  return next.type === "chart" ? { ...next, widget: { ...next.widget, id } } : next;
}

export const twinPage = (page: AppPage, name: string): AppPage => ({
  ...page,
  id: uuid(),
  name,
  items: page.items.map((item) => twin(item, 0)),
  filters: page.filters.map((filter) => ({ ...filter, id: uuid() })),
});

/** Those that are, in order. */
export const menuOf = (items: (ContextItem | false | null | undefined)[]): ContextItem[] =>
  items.filter((item): item is ContextItem => Boolean(item));

/** What the card itself offers in its heading: seeing it as a table, taking it to a file. */
export function cardActions(card: Element | null): ContextItem[] {
  const offered = [t("Ver como tabla"), t("Exportar CSV")];
  return [...(card?.querySelectorAll<HTMLElement>("header button") ?? [])].flatMap((button) => {
    const label = button.getAttribute("aria-label") ?? "";
    if (!offered.includes(label)) return [];
    const on = button.getAttribute("aria-pressed") === "true";
    return [{ label: on ? t("Ver como gráfico") : label, onClick: () => button.click() }];
  });
}
