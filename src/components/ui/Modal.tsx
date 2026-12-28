import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { t } from "@/app/i18n";

/** The dialogs that are open, the last one on top: Escape is only for that one. */
const layers: symbol[] = [];

/**
 * Modal is bottom-aligned on mobile and centered on desktop. Outside clicks close it unless
 * keepOpen (a form whose content would be lost). Escape closes the one on top, and asks first if
 * something was written in a form; then the focus goes back to where it was. Portal into body so
 * backdrop-filter panels cannot capture fixed positioning.
 */
export function Modal({
  title,
  onClose,
  children,
  wide = false,
  keepOpen = false,
  dirty,
  tall = false,
  footer,
  closable = false,
  onEscape,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** "full", as wide as the window lets it. */
  wide?: boolean | "full";
  keepOpen?: boolean;
  /** Whether closing it loses something. Without it, whether something was touched in the form. */
  dirty?: boolean;
  /** As high as the window lets it, for what fills it: a drawing. */
  tall?: boolean;
  /** What stays in sight while the rest scrolls. */
  footer?: ReactNode;
  /** With its own button to close it, for one without actions: it stays in sight. */
  closable?: boolean;
  /** Something open inside it that Escape closes first: true when there was. */
  onEscape?: () => boolean;
}) {
  const [from] = useState(() => (typeof document === "undefined" ? null : document.activeElement));
  const [leaving, setLeaving] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const latest = useRef({ onClose, keepOpen, dirty, onEscape });
  useLayoutEffect(() => {
    latest.current = { onClose, keepOpen, dirty, onEscape };
  });
  useEffect(() => {
    const layer = Symbol();
    layers.push(layer);
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (layers.at(-1) !== layer) return;
      // For whoever hears it later: it is already answered.
      event.preventDefault();
      const { onClose, keepOpen, dirty, onEscape } = latest.current;
      if (onEscape?.()) return;
      if (keepOpen && (dirty ?? touched.current)) setLeaving(true);
      else onClose();
    };
    window.addEventListener("keydown", close);
    const inside = box.current;
    if (inside && !inside.contains(document.activeElement)) inside.focus({ preventScroll: true });
    return () => {
      window.removeEventListener("keydown", close);
      layers.splice(layers.indexOf(layer), 1);
      // Only if nobody took it meanwhile.
      const now = document.activeElement;
      if (now && now !== document.body && !inside?.contains(now)) return;
      if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
    };
  }, [from]);
  const touch = () => {
    touched.current = true;
  };
  const content = (
    <>
      {closable ? (
        <button
          type="button"
          onClick={onClose}
          aria-label={t("Cerrar")}
          title={t("Cerrar")}
          className="sticky top-0 z-20 float-right -mt-2 -mr-2 ml-2 grid size-11 place-items-center rounded-md bg-surface text-muted hover:bg-elevated hover:text-fg"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      ) : null}
      {/* A file name may be one long word: it breaks anywhere, instead of widening the dialog. */}
      <h2
        title={title}
        className="line-clamp-3 font-serif text-2xl [overflow-wrap:anywhere] short:line-clamp-1 short:text-lg"
      >
        {title}
      </h2>
      <div className="mt-3 short:mt-1">{children}</div>
    </>
  );
  const dialog = (
    <div
      data-ui="overlay"
      className="fixed inset-0 z-50 flex items-end justify-center bg-inset/80 p-4 sm:items-center short:p-2"
      onMouseDown={keepOpen ? undefined : onClose}
    >
      <div
        ref={box}
        role="dialog"
        data-ui="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
        onInput={touch}
        onChange={touch}
        className={`${tall ? "h-[calc(100dvh-2rem)] short:h-[calc(100dvh-1rem)]" : "max-h-[85vh]"} w-full break-words rounded-lg border border-line bg-surface shadow-2xl outline-none ${footer ? "flex flex-col overflow-hidden" : "overflow-y-auto p-4"} ${wide === "full" ? "max-w-[100rem]" : wide ? "max-w-4xl" : "max-w-md"}`}
      >
        {footer ? (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 short:p-3">{content}</div>
            <div data-ui="dialog-actions" className="shrink-0 border-t border-line p-4 short:p-2">
              {footer}
            </div>
          </>
        ) : (
          content
        )}
      </div>
      {leaving ? (
        <Modal title={t("¿Salir sin guardar?")} onClose={() => setLeaving(false)}>
          <p className="text-sm text-muted">{t("Se pierden los cambios que no has guardado.")}</p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => setLeaving(false)}
              className="h-10 rounded-md px-4 text-sm text-muted hover:text-fg"
            >
              {t("Seguir editando")}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-10 rounded-md border border-danger/50 px-4 text-sm text-danger"
            >
              {t("Salir sin guardar")}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
  return typeof document === "undefined" ? dialog : createPortal(dialog, document.body);
}
