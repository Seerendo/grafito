import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Modal is bottom-aligned on mobile and centered on desktop; outside clicks close it unless
 * keepOpen (a form whose content would be lost); Escape closes it the same way. Portal into body so backdrop-filter panels
 * cannot capture fixed positioning.
 */
export function Modal({
  title,
  onClose,
  children,
  wide = false,
  keepOpen = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  keepOpen?: boolean;
}) {
  useEffect(() => {
    if (keepOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [keepOpen, onClose]);
  const dialog = (
    <div
      data-ui="overlay"
      className="fixed inset-0 z-50 flex items-end justify-center bg-inset/80 p-4 sm:items-center"
      onMouseDown={keepOpen ? undefined : onClose}
    >
      <div
        role="dialog"
        data-ui="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
        className={`max-h-[85vh] w-full overflow-y-auto break-words rounded-lg border border-line bg-surface p-4 shadow-2xl ${wide ? "max-w-4xl" : "max-w-md"}`}
      >
        {/* A file name may be one long word: it breaks anywhere, instead of widening the dialog. */}
        <h2 title={title} className="line-clamp-3 font-serif text-2xl [overflow-wrap:anywhere]">
          {title}
        </h2>
        <div className="mt-3">{children}</div>
      </div>
    </div>
  );
  return typeof document === "undefined" ? dialog : createPortal(dialog, document.body);
}
