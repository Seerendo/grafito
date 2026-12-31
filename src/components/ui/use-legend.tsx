import {
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";
import { usePlacement } from "./use-placement";

/** Long enough not to follow a pointer that is only passing by. */
export const LEGEND_MS = 1500;

/**
 * A legend for `anchor`, once the pointer (or the focus of the keyboard) has stayed on it for a
 * while. It takes no clicks, and is only for the eyes: what it says goes in the anchor too, for
 * a screen reader. `legend` can be drawn anywhere inside the anchor.
 */
export function useLegend(anchor: RefObject<HTMLElement | null>, text: string) {
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const panel = useRef<HTMLDivElement>(null);
  const style = usePlacement(() => anchor.current, panel, shown);
  const hide = () => {
    clearTimeout(timer.current);
    setShown(false);
  };
  const wait = (event: SyntheticEvent) => {
    clearTimeout(timer.current);
    // React also tells of what happens in a dialog that the anchor opened, which is not over it.
    const over = event.target instanceof Element ? event.target : null;
    if (over?.closest('[role="dialog"]') !== anchor.current?.closest('[role="dialog"]')) return;
    if (text) timer.current = setTimeout(() => setShown(true), LEGEND_MS);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    handlers: {
      onPointerEnter: wait,
      onPointerLeave: hide,
      // A click is an answer: the legend is not needed. A finger held down is asking for it.
      onPointerDown: (event: PointerEvent) => {
        if (event.pointerType !== "touch") hide();
      },
      onFocus: (event: FocusEvent) => {
        if (event.target.matches(":focus-visible")) wait(event);
      },
      onBlur: hide,
    },
    legend: shown
      ? createPortal(
          <div
            ref={panel}
            data-ui="legend"
            aria-hidden="true"
            style={style}
            className="pointer-events-none fixed z-50 w-max max-w-[min(18rem,calc(100vw-1rem))] rounded-lg border border-line bg-elevated px-3 py-2 text-sm text-fg shadow-2xl"
          >
            {text}
          </div>,
          document.body,
        )
      : null,
  };
}
