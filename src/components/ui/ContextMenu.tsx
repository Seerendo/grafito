import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MenuItems, type MenuItem } from "./MenuItems";

/** Margin between the context menu and viewport edge. */
const EDGE = 8;

export type ContextItem = MenuItem;

export type ContextMenuState = { x: number; y: number; items: ContextItem[] } | null;

/** Picking an item closes the menu first. */
function closing(items: ContextItem[], onClose: () => void): ContextItem[] {
  return items.map((item) =>
    item.items
      ? { ...item, items: closing(item.items, onClose) }
      : {
          ...item,
          onClick: () => {
            onClose();
            item.onClick?.();
          },
        },
  );
}

/** Open context menu; see useContextMenu. */
export function ContextMenu({
  menu,
  onClose,
}: {
  menu: NonNullable<ContextMenuState>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: menu.x, top: menu.y, ready: false });

  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    let left = menu.x + box.width > window.innerWidth - EDGE ? menu.x - box.width : menu.x;
    let top = menu.y + box.height > window.innerHeight - EDGE ? menu.y - box.height : menu.y;
    left = Math.max(EDGE, Math.min(left, window.innerWidth - box.width - EDGE));
    top = Math.max(EDGE, Math.min(top, window.innerHeight - box.height - EDGE));
    setPlace({ left, top, ready: true });
  }, [menu.x, menu.y]);

  useEffect(() => {
    const close = (event: Event) => {
      const at = event.target;
      if (event.type === "scroll" && at instanceof Element && at.closest('[role="menu"]')) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      role="menu"
      data-ui="popover"
      // What there is to choose from may have a long name, such as a microphone.
      className={`fixed z-50 max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-2xl ${
        menu.items.some((item) => item.checked !== undefined)
          ? "w-max max-w-[min(26rem,calc(100vw-1rem))] min-w-52"
          : "w-52"
      }`}
      style={{ left: place.left, top: place.top, visibility: place.ready ? "visible" : "hidden" }}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <MenuItems items={closing(menu.items, onClose)} />
    </div>,
    document.body,
  );
}
