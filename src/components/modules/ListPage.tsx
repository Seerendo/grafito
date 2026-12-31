import { useEffect, useRef, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { BAR } from "./text";

/** A list of a module: what is done with it on top, and its table on all the rest of the window. */
export function ListPage({
  tools,
  bar,
  children,
  foot,
}: {
  tools: ReactNode;
  /** What is done with the one that is chosen. */
  bar?: ReactNode;
  children: ReactNode;
  foot?: ReactNode;
}) {
  return (
    <div data-finds className="flex h-full flex-col">
      <div
        data-list-tools
        className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line p-3"
      >
        {tools}
      </div>
      {bar}
      <div className="min-h-0 flex-1">{children}</div>
      {foot}
    </div>
  );
}

/** What a list says instead of its rows. */
export const Said = ({ children }: { children: ReactNode }) => (
  <div className="p-4">{children}</div>
);

/**
 * What is done with the one that is chosen in a list. It is always there, so the rows do not move
 * under the pointer when one is chosen.
 */
export function Bar({
  chosen,
  idle,
  onOpen,
  children,
}: {
  /** What the one that is chosen is called. */
  chosen?: string;
  /** What it says while there is none. */
  idle?: string;
  onOpen?: () => void;
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const had = useRef(false);
  useEffect(() => {
    // What was done took it out of the list, with the button that was pressed: on to the next.
    if (had.current && !chosen && document.activeElement === document.body)
      box.current?.parentElement
        ?.querySelector<HTMLElement>("[data-row], [data-appointment], input")
        ?.focus({ preventScroll: true });
    had.current = Boolean(chosen);
  }, [chosen]);
  return (
    <div
      ref={box}
      role="toolbar"
      aria-label={t("Con lo seleccionado")}
      data-ui="module-bar"
      className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-1.5"
    >
      <p
        aria-live="polite"
        title={chosen}
        className={`min-w-32 flex-1 truncate text-sm ${chosen ? "font-medium" : "text-muted"}`}
      >
        {chosen || idle || t("Nada seleccionado")}
      </p>
      {chosen && onOpen ? (
        <button type="button" onClick={onOpen} className={BAR}>
          {t("Abrir")}
        </button>
      ) : null}
      {chosen ? children : null}
    </div>
  );
}
