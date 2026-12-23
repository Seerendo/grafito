/** Follow the pointer until it is let go; Escape, or the system taking it, leaves all as it was. */
export function followPointer(move: (event: PointerEvent) => void, end: (kept: boolean) => void) {
  const stop = (kept: boolean) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("keydown", key, true);
    end(kept);
  };
  const up = () => stop(true);
  const cancel = () => stop(false);
  const key = (event: globalThis.KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    stop(false);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("keydown", key, true);
}

/** Near the top or the bottom of what scrolls, it goes on. */
export function scrollAt(scroller: HTMLElement | null, y: number) {
  if (!scroller) return;
  const box = scroller.getBoundingClientRect();
  if (y < box.top + 40) scroller.scrollBy(0, -16);
  else if (y > box.bottom - 40) scroller.scrollBy(0, 16);
}
