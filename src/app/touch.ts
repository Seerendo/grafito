import { useEffect, useRef, useState, type PointerEvent } from "react";

/** What a menu needs of the event that asks for it: a right click, or a finger held down. */
export type MenuEvent = {
  clientX: number;
  clientY: number;
  preventDefault: () => void;
  stopPropagation: () => void;
};

const HOLD_MS = 500;
/** A finger that moves further than this is scrolling. */
const STILL = 10;

/** Whether the main pointer is a finger: no dragging of icons there, it scrolls. */
export function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(pointer: coarse)");
    const apply = () => setCoarse(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);
  return coarse;
}

/**
 * Icons under a finger: a tap opens (`tapped()` says whether the click came from one) and a
 * finger held still asks for the menu, which Safari does not do by itself.
 */
export function useTouchIcons(
  onHold: ((event: MenuEvent, key: string | null) => void) | undefined,
) {
  const touch = useRef(false);
  const held = useRef(false);
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const cancel = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => cancel, []);
  return {
    /** The click comes from a finger that was not held: it opens. */
    tapped: () => touch.current && !held.current,
    /** The click ends a long press: it does nothing. */
    wasHeld: () => touch.current && held.current,
    touching: () => touch.current,
    handlers: {
      onPointerDownCapture: (event: PointerEvent<HTMLElement>) => {
        cancel();
        touch.current = event.pointerType === "touch";
        held.current = false;
        if (!touch.current || !onHold) return;
        const { clientX, clientY } = event;
        const icon = (event.target as HTMLElement).closest<HTMLElement>("[data-desktop-icon]");
        press.current = {
          x: clientX,
          y: clientY,
          timer: window.setTimeout(() => {
            press.current = null;
            held.current = true;
            onHold(
              { clientX, clientY, preventDefault: () => {}, stopPropagation: () => {} },
              icon?.dataset.desktopIcon ?? null,
            );
          }, HOLD_MS),
        };
      },
      onPointerMoveCapture: (event: PointerEvent<HTMLElement>) => {
        const from = press.current;
        if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > STILL) cancel();
      },
      onPointerUpCapture: cancel,
      onPointerCancelCapture: cancel,
      onContextMenuCapture: () => {
        // The browser's own long press came first.
        if (press.current) held.current = true;
        cancel();
      },
    },
  };
}
