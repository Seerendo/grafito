import { useEffect, useRef, useState, type ReactNode } from "react";
import { ContextMenu, type ContextItem, type ContextMenuState } from "./ContextMenu";

/** A button with a menu under it. Opened with the keyboard, the menu takes the focus and gives it back. */
export function MenuButton({
  label,
  title,
  items,
  className,
  children,
}: {
  /** Only when what it shows does not say it. */
  label?: string;
  title?: string;
  /** Asked for when it opens. */
  items: () => ContextItem[];
  className: string;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const byKey = useRef(false);
  const [menu, setMenu] = useState<ContextMenuState>(null);
  useEffect(() => {
    if (!menu || !byKey.current) return;
    // Once it is in its place: until then it is hidden, and takes no focus.
    const frame = requestAnimationFrame(() => {
      // Closed meanwhile, as a page that scrolls does: its focus would go with it.
      if (!byKey.current) return;
      const all = document.querySelectorAll<HTMLElement>('body > [role="menu"]');
      [...all].at(-1)?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [menu]);
  const close = () => {
    setMenu(null);
    if (byKey.current) button.current?.focus({ preventScroll: true });
    byKey.current = false;
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        title={title ?? label}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        onClick={(event) => {
          byKey.current = event.detail === 0;
          const at = event.currentTarget.getBoundingClientRect();
          setMenu({ x: at.left, y: at.bottom, items: items() });
        }}
        className={className}
      >
        {children}
      </button>
      {menu ? <ContextMenu menu={menu} onClose={close} /> : null}
    </>
  );
}
