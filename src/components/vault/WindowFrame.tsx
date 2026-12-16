import { Copy, Minus, RefreshCw, Square, X } from "lucide-react";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { t } from "@/app/i18n";
import { useDesktopWindows } from "@/app/desktop-windows";
import { WindowContext } from "@/app/window-context";
import { refreshWindow, useRefreshes } from "@/app/window-refresh";
import type { DesktopWindow, Edge, Frame } from "@/domain/vault/windows";
import { closeWindow, useWindowLabel } from "./window-label";

/** The borders and corners that resize a window, and where each one is held. */
const EDGES: { edge: Edge; className: string }[] = [
  { edge: "n", className: "inset-x-3 top-0 h-1.5 cursor-ns-resize" },
  { edge: "s", className: "inset-x-3 bottom-0 h-1.5 cursor-ns-resize" },
  { edge: "w", className: "inset-y-3 left-0 w-1.5 cursor-ew-resize" },
  { edge: "e", className: "inset-y-3 right-0 w-1.5 cursor-ew-resize" },
  { edge: "nw", className: "top-0 left-0 size-3 cursor-nwse-resize" },
  { edge: "ne", className: "top-0 right-0 size-3 cursor-nesw-resize" },
  { edge: "sw", className: "bottom-0 left-0 size-3 cursor-nesw-resize" },
  { edge: "se", className: "right-0 bottom-0 size-4 cursor-nwse-resize" },
];

/** A maximized window comes loose once its title is dragged this far. */
const PULL_PX = 6;
const ANIMATION_MS = 200;

/**
 * Minimizing shrinks the window into its taskbar button and showing it again grows it back.
 * Returns whether the window is out of sight: only once it has shrunk.
 */
function useMinimizing(window: DesktopWindow, element: RefObject<HTMLElement | null>) {
  const [gone, setGone] = useState(window.minimized);
  const before = useRef(window.minimized);
  const { id, minimized } = window;
  useLayoutEffect(() => {
    if (before.current === minimized) return;
    before.current = minimized;
    const node = element.current;
    const tab = document.querySelector(`[data-window-tab="${CSS.escape(id)}"]`);
    const still = globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!node || !tab || still) {
      setGone(minimized);
      return;
    }
    const from = node.getBoundingClientRect();
    const to = tab.getBoundingClientRect();
    const dx = to.left + to.width / 2 - from.left - from.width / 2;
    const dy = to.top + to.height / 2 - from.top - from.height / 2;
    const away = {
      transform: `translate(${dx}px, ${dy}px) scale(${Math.max(0.05, to.width / Math.max(1, from.width))}, ${Math.max(0.05, to.height / Math.max(1, from.height))})`,
      opacity: 0,
    };
    const here = { transform: "none", opacity: 1 };
    const animation = node.animate(minimized ? [here, away] : [away, here], {
      duration: ANIMATION_MS,
      easing: minimized ? "cubic-bezier(0.4, 0, 1, 1)" : "cubic-bezier(0, 0, 0.2, 1)",
      fill: "forwards",
    });
    // A page in the background does not end its animations; a timer ends them all the same.
    const end = setTimeout(() => {
      setGone(minimized);
      requestAnimationFrame(() => animation.cancel());
    }, ANIMATION_MS);
    return () => {
      clearTimeout(end);
      animation.cancel();
      setGone(minimized);
    };
  }, [minimized, id, element]);
  return minimized && gone;
}

/**
 * A window: its title bar (drag to move, double click to maximize; a maximized one comes loose
 * when dragged, and one left at the top maximizes), its buttons, and borders that resize it. On a
 * phone (`phone`) it fills the screen.
 */
export function WindowFrame({
  window,
  focused,
  phone,
  z,
  children,
}: {
  window: DesktopWindow;
  focused: boolean;
  phone: boolean;
  z: number;
  children: ReactNode;
}) {
  const { title, icon: Icon, tint } = useWindowLabel(window.view);
  const windows = useDesktopWindows.getState;
  const refreshed = useRefreshes((state) => state.counts[window.id] ?? 0);
  const refreshing = useRefreshes((state) => Boolean(state.busy[window.id]));
  const section = useRef<HTMLElement>(null);
  const gone = useMinimizing(window, section);
  const full = phone || window.maximized;
  // A window that was already minimized when the page loaded reads nothing until it is shown.
  const [shown, setShown] = useState(!window.minimized);
  if (!shown && !window.minimized) setShown(true);
  const info = useMemo(
    () => ({ id: window.id, focused: focused && !window.minimized, refreshed }),
    [window.id, focused, window.minimized, refreshed],
  );

  const grab = useRef<{
    /** The border held; null for the title. */
    edge: Edge | null;
    x: number;
    y: number;
    frame: Frame;
    /** Still maximized: the first pull brings it down. */
    stuck: boolean;
    moved: boolean;
  } | null>(null);

  const start = (event: PointerEvent<HTMLElement>, edge: Edge | null) => {
    if (event.button !== 0 || phone || (edge && window.maximized)) return;
    if (!edge && (event.target as HTMLElement).closest("button")) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    grab.current = {
      edge,
      x: event.clientX,
      y: event.clientY,
      frame: { x: window.x, y: window.y, width: window.width, height: window.height },
      stuck: window.maximized,
      moved: false,
    };
  };
  const surface = () =>
    section.current?.offsetParent?.getBoundingClientRect() ?? { left: 0, top: 0 };
  const drag = (event: PointerEvent<HTMLElement>) => {
    const held = grab.current;
    if (!held) return;
    const dx = event.clientX - held.x;
    const dy = event.clientY - held.y;
    if (held.edge) {
      windows().resize(window.id, held.frame, held.edge, dx, dy);
      return;
    }
    if (held.stuck) {
      if (Math.hypot(dx, dy) < PULL_PX) return;
      const { left, top } = surface();
      const at = { x: event.clientX - left, y: event.clientY - top };
      const frame = windows().pullDown(window.id, at);
      if (frame) grab.current = { ...held, x: event.clientX, frame, stuck: false, moved: true };
      return;
    }
    if (dx || dy) held.moved = true;
    windows().move(window.id, { ...held.frame, x: held.frame.x + dx, y: held.frame.y + dy });
  };
  const drop = (event: PointerEvent<HTMLElement>) => {
    const held = grab.current;
    grab.current = null;
    if (!held || held.edge || held.stuck || !held.moved || event.type !== "pointerup") return;
    // Left against the top of the desktop it maximizes, keeping the place it was picked up from.
    if (event.clientY - surface().top > 2) return;
    windows().move(window.id, held.frame);
    windows().toggleMaximize(window.id);
  };

  const button =
    "grid size-8 shrink-0 place-items-center rounded text-muted hover:bg-bg hover:text-fg";
  return (
    <section
      ref={section}
      data-ui="window"
      data-window={window.id}
      data-kind={window.view.kind}
      data-focused={focused || undefined}
      data-maximized={full || undefined}
      aria-label={title}
      onPointerDownCapture={() => {
        if (!focused) windows().focus(window.id);
      }}
      className={`absolute flex flex-col overflow-hidden bg-surface ${
        // Maximized, it has no frame of its own: the desktop's border and corners show instead.
        full
          ? "[border-top-left-radius:inherit] [border-top-right-radius:inherit]"
          : "rounded-lg border border-line shadow-2xl"
      } ${gone ? "hidden" : ""} ${window.minimized ? "pointer-events-none" : ""}`}
      style={{
        // Solid whatever the design: the modern one clears backgrounds inside the workspace.
        backgroundColor: "var(--color-surface)",
        zIndex: z,
        ...(full
          ? { inset: 0 }
          : { left: window.x, top: window.y, width: window.width, height: window.height }),
      }}
    >
      <header
        data-ui="window-title"
        onPointerDown={(event) => start(event, null)}
        onPointerMove={drag}
        onPointerUp={drop}
        onPointerCancel={drop}
        onDoubleClick={(event) => {
          if (phone || (event.target as HTMLElement).closest("button")) return;
          windows().toggleMaximize(window.id);
        }}
        className={`flex h-10 shrink-0 items-center gap-1 border-b border-line pr-1 pl-3 select-none ${
          focused ? "bg-elevated" : "bg-surface"
        } ${phone ? "" : "touch-none"}`}
      >
        <Icon className={`mr-1 size-4 shrink-0 ${tint}`} aria-hidden />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{title}</h2>
        <button
          type="button"
          data-ui="window-refresh"
          aria-label={t("Actualizar ventana")}
          title={t("Actualizar ventana")}
          aria-busy={refreshing}
          onClick={() => refreshWindow(window)}
          className={button}
        >
          <RefreshCw className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} />
        </button>
        <button
          type="button"
          data-ui="window-minimize"
          aria-label={t("Minimizar")}
          title={t("Minimizar")}
          onClick={() => windows().minimize(window.id)}
          className={button}
        >
          <Minus className="size-4" />
        </button>
        {phone ? null : (
          <button
            type="button"
            data-ui="window-maximize"
            aria-label={window.maximized ? t("Restaurar") : t("Maximizar")}
            title={window.maximized ? t("Restaurar") : t("Maximizar")}
            onClick={() => windows().toggleMaximize(window.id)}
            className={button}
          >
            {window.maximized ? <Copy className="size-3.5" /> : <Square className="size-3.5" />}
          </button>
        )}
        <button
          type="button"
          data-ui="window-close"
          aria-label={t("Cerrar ventana")}
          title={t("Cerrar ventana")}
          onClick={() => closeWindow(window)}
          className="grid size-8 shrink-0 place-items-center rounded text-muted hover:bg-danger/80 hover:text-white"
        >
          <X className="size-4" />
        </button>
      </header>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <WindowContext.Provider value={info}>{shown ? children : null}</WindowContext.Provider>
      </div>
      {full
        ? null
        : EDGES.map(({ edge, className }) => (
            <div
              key={edge}
              data-ui={edge === "se" ? "window-resize" : "window-edge"}
              data-edge={edge}
              aria-hidden
              onPointerDown={(event) => start(event, edge)}
              onPointerMove={drag}
              onPointerUp={drop}
              onPointerCancel={drop}
              className={`absolute z-10 touch-none ${className}`}
            />
          ))}
    </section>
  );
}
