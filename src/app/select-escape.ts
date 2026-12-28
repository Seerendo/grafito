/** How long after its list has closed the Escape that closed it may still arrive. */
const LATE_MS = 100;

/**
 * The `<select>` whose list it is, not one that is always drawn whole. Where the page styles that
 * list (`appearance: base-select`), the focus and the keys are of its options.
 */
const droppable = (target: EventTarget | null): HTMLSelectElement | null => {
  const select = target instanceof Element ? target.closest("select") : null;
  return select && !select.multiple && select.size <= 1 && !select.disabled ? select : null;
};
/** Whether its list is open, where the browser tells. */
const isOpen = (select: HTMLSelectElement) => {
  try {
    return select.matches(":open");
  } catch {
    return false;
  }
};
const opens = (event: KeyboardEvent) =>
  event.key === " " ||
  event.key === "F4" ||
  (event.altKey && (event.key === "ArrowDown" || event.key === "ArrowUp"));

/**
 * The first Escape closes the list of a `<select>`, and only that. Some browsers keep the key for
 * the list; others give it to the page too, where it also closed the dialog, with what was
 * written in it. So which list was opened is remembered here, until it is known to be closed.
 */
export function installSelectEscape(): () => void {
  let opened: HTMLSelectElement | null = null;
  let turn = 0;
  const forget = () => {
    opened = null;
    turn += 1;
  };
  const remember = (select: HTMLSelectElement) => {
    forget();
    opened = select;
    const mine = turn;
    // Where the browser tells, it is forgotten when it closes in any other way.
    let seen = false;
    const look = () => {
      if (mine !== turn) return;
      if (isOpen(select)) seen = true;
      else if (seen) return void setTimeout(() => mine === turn && forget(), LATE_MS);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  };
  const onMouse = (event: MouseEvent) => {
    const select = droppable(event.target);
    if (select && event.button === 0 && !isOpen(select)) remember(select);
    else forget();
  };
  const onKey = (event: KeyboardEvent) => {
    const select = droppable(event.target);
    if (event.key === "Escape") {
      if (select && (select === opened || isOpen(select))) event.stopImmediatePropagation();
      forget();
    } else if (select && opens(event)) remember(select);
    else if (event.key === "Tab" || event.key === "Enter") forget();
  };
  // Into its own list and back is not leaving it.
  const onLeave = (event: FocusEvent) => {
    if (!opened || droppable(event.relatedTarget) !== opened) forget();
  };
  // Its list kept the key down: the next Escape is for whoever comes after.
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === "Escape") forget();
  };
  window.addEventListener("mousedown", onMouse, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("change", forget, true);
  window.addEventListener("focusout", onLeave, true);
  return () => {
    forget();
    window.removeEventListener("mousedown", onMouse, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("change", forget, true);
    window.removeEventListener("focusout", onLeave, true);
  };
}
