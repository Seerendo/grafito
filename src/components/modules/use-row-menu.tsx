import type { MouseEvent } from "react";
import { flushSync } from "react-dom";
import { t } from "@/app/i18n";
import { actionsIn } from "@/components/ui/use-auto-context-menu";
import { useContextMenu } from "@/components/ui/use-context-menu";

const SEEN = (one: HTMLElement) => one.getClientRects().length > 0;

/** The bar of the list a row is in, if it has one. */
function barOf(row: HTMLElement, panel: HTMLElement): HTMLElement | null {
  for (let up = row.parentElement; up && panel.contains(up); up = up.parentElement) {
    const bar = [...up.querySelectorAll<HTMLElement>('[data-ui="module-bar"]')].find(SEEN);
    if (bar) return bar;
  }
  return null;
}

/**
 * The right click of the screens of a module. On a row it chooses it and offers what its bar does
 * with it; elsewhere in a list, what is on top of it; in a form, what its head and its foot do. A
 * field keeps the menu of the browser.
 */
export function useRowMenu() {
  const menu = useContextMenu();
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    const panel = event.currentTarget;
    // What is drawn over it, such as a dialog, is not of it.
    if (event.defaultPrevented || !panel.contains(target)) return;
    if (target.closest("input, textarea, select, [contenteditable='true']")) return;
    if (window.getSelection()?.toString()) return;
    const row = target.closest<HTMLElement>("[data-row]");
    if (row) {
      flushSync(() => row.click());
      const bar = barOf(row, panel);
      const items = bar ? actionsIn(bar) : [];
      if (!items.length && row.dataset.closed === undefined)
        items.push({
          label: t("Abrir"),
          onClick: () => row.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true })),
        });
      return menu.open(event, items);
    }
    const page = target.closest<HTMLElement>("[data-finds], form");
    if (!page || !panel.contains(page)) return;
    const parts = page.matches("form")
      ? ":scope > header, :scope > footer"
      : ":scope > [data-list-tools]";
    menu.open(event, [...page.querySelectorAll<HTMLElement>(parts)].flatMap(actionsIn));
  };
  return { onContextMenu, element: menu.element };
}
