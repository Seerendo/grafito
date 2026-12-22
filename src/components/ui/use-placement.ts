import { useLayoutEffect, useState, type RefObject } from "react";
import { placePopover, type Placement } from "@/domain/popover";

/** Until it is measured. Not visibility: a hidden field cannot take the focus. */
const HIDDEN = { top: 0, left: 0, maxHeight: 0, opacity: 0 };

/**
 * Keep a fixed panel beside its anchor and inside the screen while it is open: it moves when
 * what it holds grows (a search that finds more), when anything scrolls and when the window
 * changes size. Returns the style of the panel; `cap` is its own largest height.
 */
export function usePlacement(
  anchor: () => Element | null | undefined,
  panel: RefObject<HTMLElement | null>,
  open = true,
  cap = Infinity,
) {
  const [place, setPlace] = useState<Placement | null>(null);
  useLayoutEffect(() => {
    if (!open) return setPlace(null);
    const move = () => {
      const from = anchor()?.getBoundingClientRect();
      const box = panel.current;
      if (!from || !box) return;
      // Its whole height, not the one a previous limit left it with.
      const border = box.offsetHeight - box.clientHeight;
      const height = Math.min(cap, box.scrollHeight + border);
      const next = placePopover(
        from,
        { width: box.offsetWidth, height },
        { width: window.innerWidth, height: window.innerHeight },
      );
      setPlace((now) =>
        now &&
        now.top === next.top &&
        now.left === next.left &&
        now.maxHeight === Math.min(cap, next.maxHeight)
          ? now
          : { ...next, maxHeight: Math.min(cap, next.maxHeight) },
      );
    };
    move();
    const observer = new ResizeObserver(move);
    if (panel.current) {
      observer.observe(panel.current);
      for (const child of panel.current.children) observer.observe(child);
    }
    const scrolled = (event: Event) => {
      if (!panel.current?.contains(event.target as Node)) move();
    };
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", move);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", move);
    };
    // The anchor is read each time; the panel is the same while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cap]);
  return place ?? HIDDEN;
}
