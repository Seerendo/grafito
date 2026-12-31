import { Copy, Minus, Network, RefreshCw, Square, X } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import { t } from "@/app/i18n";
import { useDesktopWindows } from "@/app/desktop-windows";
import { refreshWindow } from "@/app/window-refresh";
import { taskbarAction, type DesktopWindow } from "@/domain/vault/windows";
import { Mark } from "@/components/brand/Mark";
import { ICONS, TINT, type useStartIcons } from "./desktop-icons";
import { closeWindow, useWindowLabel } from "./window-label";

/** The Grafito mark opens the places of the vault, like a start menu. */
export function StartMenu({
  icons,
  onOpen,
  onGraph,
}: {
  icons: ReturnType<typeof useStartIcons>;
  onOpen: (key: string) => void;
  /** The graph of the vault; missing where it is not available. */
  onGraph?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: globalThis.MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const item =
    "flex h-10 w-full items-center gap-3 rounded-md px-3 text-left text-sm text-fg hover:bg-elevated";
  return (
    <div ref={root} className="relative shrink-0">
      <button
        type="button"
        data-ui="start"
        aria-label={`${t("Grafito")}: ${t("Inicio")}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={`flex h-10 items-center gap-1 rounded-md px-2 text-fg hover:bg-elevated ${open ? "bg-elevated" : ""}`}
      >
        <Mark />
        <span className="hidden font-semibold tracking-tight select-none sm:inline">
          {t("Grafito")}
        </span>
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={t("Inicio")}
          data-ui="start-menu"
          className="absolute bottom-full left-0 z-[60] mb-2 w-72 max-w-[calc(100vw-1rem)] rounded-xl border border-line bg-surface p-2 shadow-2xl"
        >
          {icons.map((icon) => {
            const Icon = icon.icon ?? ICONS[icon.kind];
            return (
              <button
                key={icon.key}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onOpen(icon.key);
                }}
                className={item}
              >
                <Icon className={`size-5 shrink-0 ${TINT[icon.kind] ?? "text-muted"}`} />
                {icon.name}
              </button>
            );
          })}
          {onGraph ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onGraph();
              }}
              className={item}
            >
              <Network className="size-5 shrink-0 text-muted" />
              {t("Grafo")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Further than this the pointer is dragging, not clicking. */
const DRAG_PX = 5;

export function TaskbarButton({
  window,
  focused,
  compact,
  onMenu,
}: {
  window: DesktopWindow;
  focused: string | null;
  /** On a phone: only the icon. */
  compact: boolean;
  /** A right click: the window's menu, at this distance from the left of the screen. */
  onMenu: (x: number) => void;
}) {
  const { title, icon: Icon, tint } = useWindowLabel(window.view);
  const front = window.id === focused && !window.minimized;
  const grab = useRef<{ x: number; inside: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const [moving, setMoving] = useState(false);
  const button = useRef<HTMLDivElement>(null);
  // With more windows than fit, the one in front has its button in sight.
  useEffect(() => {
    if (front) button.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [front]);

  // Held and moved, the button follows the pointer and takes the place it is over.
  const drag = (event: PointerEvent<HTMLElement>) => {
    const held = grab.current;
    const tab = event.currentTarget;
    const bar = tab.parentElement;
    if (!held || !bar) return;
    if (!held.moved) {
      if (Math.abs(event.clientX - held.x) < DRAG_PX) return;
      held.moved = true;
      dragged.current = true;
      setMoving(true);
      tab.setPointerCapture(event.pointerId);
    }
    tab.style.transform = "";
    const all = [...bar.children];
    const own = tab.getBoundingClientRect();
    const left = event.clientX - held.inside;
    // Its edge on the side it moves towards, against the middle of each neighbour.
    const index = all.filter((item) => {
      if (item === tab) return false;
      const box = item.getBoundingClientRect();
      const middle = box.left + box.width / 2;
      return box.left < own.left ? left > middle : left + own.width > middle;
    }).length;
    if (index !== all.indexOf(tab))
      flushSync(() => useDesktopWindows.getState().reorderTab(window.id, index));
    tab.style.transform = `translateX(${left - tab.getBoundingClientRect().left}px)`;
  };
  const drop = (event: PointerEvent<HTMLElement>) => {
    event.currentTarget.style.transform = "";
    grab.current = null;
    setMoving(false);
    // The click that ends a drag comes right after; a later one is a click again.
    setTimeout(() => {
      dragged.current = false;
    });
  };

  return (
    <div
      ref={button}
      onPointerDown={(event) => {
        // A finger scrolls the buttons.
        if (event.button !== 0 || event.pointerType === "touch") return;
        if ((event.target as HTMLElement).closest('[data-ui="tab-close"]')) return;
        const box = event.currentTarget.getBoundingClientRect();
        grab.current = { x: event.clientX, inside: event.clientX - box.left, moved: false };
      }}
      onPointerMove={drag}
      onPointerUp={drop}
      onPointerCancel={drop}
      onClickCapture={(event) => {
        if (!dragged.current) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      className={`group/tab relative flex h-10 items-center rounded-md border text-sm ${
        compact ? "w-11 shrink-0" : "w-44 min-w-0 shrink"
      } ${moving ? "z-10 shadow-lg" : "transition-colors"} ${
        front
          ? "border-line bg-elevated text-fg shadow-sm"
          : window.minimized
            ? "border-transparent text-faint hover:bg-elevated/60 hover:text-fg"
            : "border-transparent text-muted hover:bg-elevated/60 hover:text-fg"
      }`}
    >
      <button
        type="button"
        data-window-tab={window.id}
        aria-pressed={front}
        aria-label={title}
        title={title}
        onClick={() => {
          const windows = useDesktopWindows.getState();
          if (taskbarAction(window, focused) === "minimize") windows.minimize(window.id);
          else windows.focus(window.id);
        }}
        // A middle click closes it, as on a browser tab.
        onAuxClick={(event) => {
          if (event.button === 1) closeWindow(window);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          onMenu(event.clientX);
        }}
        className={`flex h-full min-w-0 flex-1 items-center gap-2.5 text-left ${
          compact ? "justify-center" : "pr-8 pl-3"
        }`}
      >
        <Icon className={`size-5 shrink-0 ${tint}`} />
        {compact ? null : <span className="truncate">{title}</span>}
      </button>
      {compact ? null : (
        <button
          type="button"
          data-ui="tab-close"
          aria-label={t("Cerrar ventana")}
          title={t("Cerrar ventana")}
          onClick={() => closeWindow(window)}
          className={`absolute right-1 grid size-7 place-items-center rounded text-muted hover:bg-danger/80 hover:text-white focus-visible:opacity-100 ${
            front ? "opacity-100" : "opacity-0 group-hover/tab:opacity-100"
          }`}
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/** A taskbar button's right-click menu: show or minimize, maximize, close it or the others. */
export function TabMenu({
  window,
  others,
  x,
  phone,
  onClose,
}: {
  window: DesktopWindow | null;
  others: DesktopWindow[];
  x: number;
  /** Windows fill the screen there: nothing to maximize. */
  phone: boolean;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (event: globalThis.MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    globalThis.addEventListener("mousedown", away);
    globalThis.addEventListener("keydown", onKey);
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      globalThis.removeEventListener("mousedown", away);
      globalThis.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  if (!window) return null;
  const windows = useDesktopWindows.getState();
  const act = (run: () => void) => () => {
    onClose();
    run();
  };
  const item =
    "flex h-9 w-full items-center gap-3 rounded-md px-3 text-left text-sm text-fg hover:bg-elevated focus-visible:bg-elevated outline-none disabled:opacity-40 disabled:hover:bg-transparent";
  const left = Math.max(8, Math.min(x - 24, globalThis.innerWidth - 232));
  return (
    <div
      ref={root}
      role="menu"
      data-ui="tab-menu"
      aria-label={t("Ventana")}
      className="fixed bottom-16 z-[60] w-56 rounded-xl border border-line bg-surface p-1.5 shadow-2xl"
      style={{ left }}
    >
      {window.minimized ? (
        <button
          type="button"
          role="menuitem"
          className={item}
          onClick={act(() => windows.focus(window.id))}
        >
          <Square className="size-4 text-muted" />
          {t("Mostrar")}
        </button>
      ) : (
        <button
          type="button"
          role="menuitem"
          className={item}
          onClick={act(() => windows.minimize(window.id))}
        >
          <Minus className="size-4 text-muted" />
          {t("Minimizar")}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={act(() => refreshWindow(window))}
      >
        <RefreshCw className="size-4 text-muted" />
        {t("Actualizar")}
      </button>
      {phone ? null : (
        <button
          type="button"
          role="menuitem"
          className={item}
          onClick={act(() => {
            windows.toggleMaximize(window.id);
            windows.focus(window.id);
          })}
        >
          {window.maximized ? (
            <Copy className="size-4 text-muted" />
          ) : (
            <Square className="size-4 text-muted" />
          )}
          {window.maximized ? t("Restaurar") : t("Maximizar")}
        </button>
      )}
      <div className="my-1 border-t border-line" />
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={act(() => closeWindow(window))}
      >
        <X className="size-4 text-muted" />
        {t("Cerrar ventana")}
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={others.length === 0}
        className={item}
        onClick={act(() => others.forEach((one) => closeWindow(one)))}
      >
        <span className="size-4" />
        {t("Cerrar las demás")}
      </button>
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={act(() => [window, ...others].forEach((one) => closeWindow(one)))}
      >
        <span className="size-4" />
        {t("Cerrar todas")}
      </button>
    </div>
  );
}
