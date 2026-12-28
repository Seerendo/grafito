import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "@/app/i18n";

/** A part of the settings that the index names; one that shows nothing is not in it. */
export function Part({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div
      data-part={id}
      data-label={label}
      tabIndex={-1}
      className="min-w-0 outline-none empty:hidden"
    >
      {children}
    </div>
  );
}

const partsIn = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLElement>(":scope > [data-part]:not(:empty)"),
];
/** Only the page under the tabs moves: `scrollIntoView` moves also what is around it. */
const go = (part: HTMLElement | null | undefined) => {
  if (!part) return;
  let page = part.parentElement;
  while (page && !/auto|scroll/.test(getComputedStyle(page).overflowY)) page = page.parentElement;
  if (page)
    page.scrollTop += part.getBoundingClientRect().top - page.getBoundingClientRect().top - GAP;
  part.focus({ preventScroll: true });
};
const GAP = 16;
/** Parts read what they show by themselves: until then, the one that was asked for moves. */
const SETTLE_MS = 1500;

/** The settings with their index: at the side where there is room, on top where there is not. */
export function SettingsIndex({ start, children }: { start?: string; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [parts, setParts] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    const root = body.current;
    if (!root) return;
    const read = () => {
      const next = partsIn(root).map((one) => ({
        id: one.dataset.part!,
        label: one.dataset.label!,
      }));
      setParts((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const root = body.current;
    if (!root || !start) return;
    const show = () => go(partsIn(root).find((one) => one.dataset.part === start));
    show();
    const observer = new ResizeObserver(show);
    observer.observe(root);
    const stop = () => observer.disconnect();
    const timer = setTimeout(stop, SETTLE_MS);
    // Whoever scrolls already is not taken back.
    root.addEventListener("wheel", stop, { once: true, passive: true });
    root.addEventListener("pointerdown", stop, { once: true });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [start]);
  return (
    <div className="grid grid-cols-1 items-start gap-4 @4xl:grid-cols-[12rem_minmax(0,1fr)] @4xl:gap-6">
      <nav
        aria-label={t("Secciones de los ajustes")}
        data-ui="settings-index"
        className="@4xl:sticky @4xl:top-0"
      >
        <ul className="relative flex gap-1 overflow-x-auto @4xl:grid">
          {parts.map((one) => (
            <li key={one.id} className="shrink-0">
              <button
                type="button"
                onClick={() =>
                  go(body.current && partsIn(body.current).find((p) => p.dataset.part === one.id))
                }
                className="h-11 w-full rounded-md px-3 text-left text-sm whitespace-nowrap text-muted hover:bg-elevated hover:text-fg"
              >
                {one.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div ref={body} className="grid min-w-0 grid-cols-1 gap-6">
        {children}
      </div>
    </div>
  );
}
