import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { useWindowInfo } from "@/app/window-context";
import { stepPicture } from "@/domain/vault/gallery";
import type { Pictures } from "./use-folder-pictures";

/** A swipe at least this long, and more sideways than up or down, changes the picture. */
const SWIPE = 50;

/**
 * Where the file viewer shows a file. With other pictures in the folder, it goes through them:
 * the arrows at the sides, the arrow keys in the window in front, or a swipe.
 */
export function PictureFrame({
  docId,
  pictures,
  flush = false,
  children,
}: {
  docId: string;
  pictures?: Pictures;
  /** The viewer reaches the borders: it has its own margins. */
  flush?: boolean;
  children: ReactNode;
}) {
  const { focused } = useWindowInfo();
  const ids = pictures?.ids ?? [];
  const at = ids.indexOf(docId);
  const many = at >= 0 && ids.length > 1;
  const go = (by: number) => {
    const next = stepPicture(ids, docId, by);
    if (next) pictures?.show(next);
  };
  const step = useRef(go);
  useEffect(() => {
    step.current = go;
  });
  useEffect(() => {
    if (!many || !focused) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"]',
        )
      )
        return;
      event.preventDefault();
      step.current(event.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [many, focused]);
  const from = useRef<{ x: number; y: number } | null>(null);

  const arrow = (by: -1 | 1) => (
    <button
      type="button"
      aria-label={by < 0 ? t("Imagen anterior") : t("Imagen siguiente")}
      title={by < 0 ? t("Imagen anterior") : t("Imagen siguiente")}
      onClick={() => go(by)}
      className={`absolute top-1/2 z-10 grid size-11 -translate-y-1/2 place-items-center rounded-full border border-line bg-surface/85 text-fg shadow-lg hover:bg-elevated ${by < 0 ? "left-3" : "right-3"}`}
    >
      {by < 0 ? <ChevronLeft className="size-5" /> : <ChevronRight className="size-5" />}
    </button>
  );

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-ui={many ? "gallery" : undefined}>
      <div
        className={`min-h-0 flex-1 overflow-auto ${flush ? "" : "p-2 sm:p-4"} ${many ? "sm:px-18" : ""}`}
        onTouchStart={(event) => {
          const touch = event.touches.length === 1 ? event.touches[0] : undefined;
          from.current = many && touch ? { x: touch.clientX, y: touch.clientY } : null;
        }}
        onTouchEnd={(event) => {
          const start = from.current;
          from.current = null;
          const touch = event.changedTouches[0];
          if (!start || !touch) return;
          const dx = touch.clientX - start.x;
          if (Math.abs(dx) < SWIPE || Math.abs(dx) < 2 * Math.abs(touch.clientY - start.y)) return;
          go(dx > 0 ? -1 : 1);
        }}
      >
        {many ? <div className="flex h-full flex-col justify-center">{children}</div> : children}
      </div>
      {many ? (
        <>
          {arrow(-1)}
          {arrow(1)}
          <p
            role="status"
            className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-line bg-surface/85 px-3 py-1 text-xs text-muted"
          >
            {t("{0} de {1}", { 0: at + 1, 1: ids.length })}
          </p>
        </>
      ) : null}
    </div>
  );
}
