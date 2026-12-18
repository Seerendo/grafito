import { useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { flushSync } from "react-dom";

/** How far the pointer moves before a press on a tab becomes a drag. */
const DRAG_PX = 5;

/**
 * Drag a tab along its row to reorder it, as the taskbar's buttons do. The tabs that move are the
 * row's children with `data-drag-tab`; onMove gets the index among them the tab is over. A click
 * that ends a drag does not select the tab, and a finger scrolls the row instead.
 */
export function useTabDrag(onMove: (index: number) => void) {
  const grab = useRef<{ x: number; inside: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const [moving, setMoving] = useState(false);

  const move = (event: PointerEvent<HTMLElement>) => {
    const held = grab.current;
    const tab = event.currentTarget;
    const row = tab.parentElement;
    if (!held || !row) return;
    if (!held.moved) {
      if (Math.abs(event.clientX - held.x) < DRAG_PX) return;
      held.moved = true;
      dragged.current = true;
      setMoving(true);
      tab.setPointerCapture(event.pointerId);
    }
    tab.style.transform = "";
    const all = [...row.querySelectorAll<HTMLElement>(":scope > [data-drag-tab]")];
    const own = tab.getBoundingClientRect();
    const left = event.clientX - held.inside;
    // Its edge on the side it moves towards, against the middle of each neighbour.
    const index = all.filter((item) => {
      if (item === tab) return false;
      const box = item.getBoundingClientRect();
      const middle = box.left + box.width / 2;
      return box.left < own.left ? left > middle : left + own.width > middle;
    }).length;
    if (index !== all.indexOf(tab)) flushSync(() => onMove(index));
    tab.style.transform = `translateX(${left - tab.getBoundingClientRect().left}px)`;
  };
  const drop = (event: PointerEvent<HTMLElement>) => {
    event.currentTarget.style.transform = "";
    grab.current = null;
    setMoving(false);
    // The click that ends a drag comes right after; a later one is a click again.
    setTimeout(() => {
      dragged.current = false;
    });
  };

  return {
    moving,
    handlers: {
      "data-drag-tab": "",
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0 || event.pointerType === "touch") return;
        if ((event.target as HTMLElement).closest("[data-tab-close]")) return;
        const box = event.currentTarget.getBoundingClientRect();
        grab.current = { x: event.clientX, inside: event.clientX - box.left, moved: false };
      },
      onPointerMove: move,
      onPointerUp: drop,
      onPointerCancel: drop,
      onClickCapture: (event: MouseEvent<HTMLElement>) => {
        if (!dragged.current) return;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}
