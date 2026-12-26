import { Check, ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

/** Margin between a menu and the viewport edge. */
const EDGE = 8;
/** Narrower than this there is no room beside the menu: the submenu unfolds inside it. */
const BESIDE = 560;

export type MenuItem = {
  label: string;
  onClick?: () => void;
  danger?: boolean;
  /** One of several to choose from: whether it is the chosen one. */
  checked?: boolean;
  /** Colours to choose from, as dots in one row. */
  dots?: { label: string; className: string; checked: boolean; onClick: () => void }[];
  /** A submenu, such as «Nuevo». */
  items?: MenuItem[];
};

/**
 * A context menu's items. Arrow keys move, the right arrow (or the pointer, or a tap) opens a
 * submenu beside its item and the left one closes it.
 */
export function MenuItems({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState<string | null>(null);

  const move = (event: KeyboardEvent<HTMLElement>) => {
    const dot = event.currentTarget.dataset.dot !== undefined;
    const next = event.key === "ArrowDown" || (dot && event.key === "ArrowRight");
    if (!next && event.key !== "ArrowUp" && !(dot && event.key === "ArrowLeft")) return;
    const menu = event.currentTarget.closest('[role="menu"]');
    const all = [...(menu?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const at = all.indexOf(event.currentTarget);
    const step = next ? 1 : -1;
    event.preventDefault();
    event.stopPropagation();
    all[(at + step + all.length) % all.length]?.focus();
  };

  return items.map((item) =>
    item.items ? (
      <Submenu
        key={item.label}
        item={item}
        open={open === item.label}
        onOpen={(on) => setOpen(on ? item.label : null)}
        onMove={move}
      />
    ) : item.dots ? (
      <div
        key={item.label}
        role="group"
        aria-label={item.label}
        onPointerEnter={() => setOpen(null)}
        className="flex h-11 shrink-0 items-center px-1.5 md:h-9"
      >
        {item.dots.map((dot) => (
          <button
            key={dot.label}
            type="button"
            role="menuitemradio"
            aria-checked={dot.checked}
            aria-label={dot.label}
            title={dot.label}
            data-dot=""
            onClick={dot.onClick}
            onKeyDown={move}
            className="group/dot grid h-full min-w-0 flex-1 place-items-center outline-none"
          >
            <span
              className={`grid size-4 place-items-center rounded-full transition-transform group-hover/dot:scale-125 group-focus-visible/dot:scale-125 ${dot.className} ${
                dot.checked ? "ring-2 ring-fg/70 ring-offset-2 ring-offset-surface" : ""
              }`}
            />
          </button>
        ))}
      </div>
    ) : (
      <button
        key={item.label + (item.danger ? "-danger" : "")}
        type="button"
        role={item.checked === undefined ? "menuitem" : "menuitemradio"}
        aria-checked={item.checked}
        onClick={item.onClick}
        onPointerEnter={() => setOpen(null)}
        onKeyDown={move}
        className={`flex h-11 w-full shrink-0 items-center rounded-md px-3 text-left text-sm outline-none hover:bg-elevated focus-visible:bg-elevated md:h-9 ${
          item.danger ? "text-danger" : "text-fg"
        }`}
      >
        {item.checked === undefined ? (
          item.label
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.checked ? <Check aria-hidden className="size-4 shrink-0 text-accent" /> : null}
          </>
        )}
      </button>
    ),
  );
}

function Submenu({
  item,
  open,
  onOpen,
  onMove,
}: {
  item: MenuItem;
  open: boolean;
  onOpen: (open: boolean) => void;
  onMove: (event: KeyboardEvent<HTMLElement>) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const byKey = useRef(false);
  const [inside] = useState(() => window.innerWidth < BESIDE);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || inside) {
      setPlace(null);
      return;
    }
    const from = button.current?.getBoundingClientRect();
    const box = list.current?.getBoundingClientRect();
    if (!from || !box) return;
    const bar = document.querySelector('[data-ui="taskbar"]');
    const bottom = bar ? bar.getBoundingClientRect().top : window.innerHeight;
    const right = from.right + 2;
    setPlace({
      left: right + box.width > window.innerWidth - EDGE ? from.left - box.width - 2 : right,
      top: Math.max(EDGE, Math.min(from.top - 5, bottom - box.height - EDGE)),
    });
  }, [open, inside]);

  // Opened with the keyboard, the first item takes the focus.
  useLayoutEffect(() => {
    if (!open || !byKey.current || (!inside && !place)) return;
    byKey.current = false;
    list.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open, inside, place]);

  const back = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft") return;
    event.preventDefault();
    event.stopPropagation();
    onOpen(false);
    button.current?.focus();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          // A click of the mouse on what hovering already opened leaves it open.
          byKey.current = event.detail === 0;
          onOpen(inside ? !open : true);
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse" && !inside) onOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") {
            event.preventDefault();
            byKey.current = true;
            onOpen(true);
          } else onMove(event);
        }}
        className={`flex h-11 w-full shrink-0 items-center gap-2 rounded-md px-3 text-left text-sm text-fg outline-none hover:bg-elevated focus-visible:bg-elevated md:h-9 ${
          open ? "bg-elevated" : ""
        }`}
      >
        <span className="flex-1">{item.label}</span>
        <ChevronRight
          className={`size-4 text-faint transition-transform ${inside && open ? "rotate-90" : ""}`}
        />
      </button>
      {open && inside ? (
        <div
          ref={list}
          role="menu"
          aria-label={item.label}
          onKeyDown={back}
          className="border-l border-line ml-3 pl-1"
        >
          <MenuItems items={item.items ?? []} />
        </div>
      ) : null}
      {open && !inside
        ? createPortal(
            <div
              ref={list}
              role="menu"
              aria-label={item.label}
              data-ui="popover"
              data-submenu
              className="fixed z-[51] max-h-[calc(100dvh-1rem)] w-56 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-2xl"
              style={{
                left: place?.left ?? 0,
                top: place?.top ?? 0,
                visibility: place ? "visible" : "hidden",
              }}
              onKeyDown={back}
              onMouseDown={(event) => event.stopPropagation()}
              onContextMenu={(event) => event.preventDefault()}
            >
              <MenuItems items={item.items ?? []} />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
