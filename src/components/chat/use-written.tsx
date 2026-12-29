import { useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

type Open<Item> = { at: number; items: Item[]; index: number };

/**
 * The list that opens over a field while something is written after a sign: a person after an @, a
 * package after a #. `writing` finds, before the cursor, the sign and what follows it.
 */
export function useWritten<Item>({
  field,
  writing,
  find,
  onPick,
  keyOf,
  row,
  label,
  ui,
  off = false,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  writing: RegExp;
  find: (query: string) => Promise<Item[]>;
  /** `at` is where the sign is. */
  onPick: (at: number, item: Item) => void;
  keyOf: (item: Item) => string;
  row: (item: Item) => ReactNode;
  label: string;
  ui: string;
  off?: boolean;
}) {
  const [open, setOpen] = useState<Open<Item> | null>(null);
  const list = useId();
  const turn = useRef(0);
  /** Chosen, or closed with Escape: not again for the same sign. */
  const refused = useRef(-1);
  const close = () => {
    turn.current += 1;
    setOpen(null);
  };
  const look = () => {
    if (off) return;
    const element = field.current;
    const cursor = element?.selectionStart ?? 0;
    const query =
      element && element.selectionEnd === cursor
        ? writing.exec(element.value.slice(0, cursor))?.[1]
        : undefined;
    if (query === undefined) {
      refused.current = -1;
      if (open) close();
      else turn.current += 1;
      return;
    }
    const at = cursor - query.length - 1;
    if (refused.current === at) return;
    const mine = ++turn.current;
    void find(query.trimEnd()).then((items) => {
      if (turn.current !== mine) return;
      setOpen((old) =>
        items.length ? { at, items, index: old?.at === at ? old.index % items.length : 0 } : null,
      );
    });
  };
  const pick = (item: Item) => {
    if (!open) return;
    refused.current = open.at;
    close();
    onPick(open.at, item);
  };
  /** True when the key was for the list. */
  const onKey = (event: KeyboardEvent): boolean => {
    if (!open || event.nativeEvent.isComposing) return false;
    const { items, index } = open;
    const step = { ArrowDown: 1, ArrowUp: items.length - 1 }[event.key];
    if (step) setOpen({ ...open, index: (index + step) % items.length });
    else if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") pick(items[index]!);
    else if (event.key === "Escape") {
      refused.current = open.at;
      close();
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
  return {
    look,
    close,
    onKey,
    aria: open
      ? {
          "aria-controls": list,
          "aria-activedescendant": `${list}-${open.index}`,
          "aria-autocomplete": "list" as const,
        }
      : {},
    element: open ? (
      <ul
        id={list}
        role="listbox"
        data-ui={ui}
        aria-label={label}
        className="absolute bottom-full left-0 z-20 mb-1 max-h-72 w-96 max-w-full overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-xl"
      >
        {open.items.map((item, index) => (
          <li
            key={keyOf(item)}
            id={`${list}-${index}`}
            role="option"
            aria-selected={index === open.index}
            // The field keeps the cursor.
            onMouseDown={(event) => {
              event.preventDefault();
              pick(item);
            }}
            className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-elevated aria-selected:bg-elevated pointer-coarse:min-h-11"
          >
            {row(item)}
          </li>
        ))}
      </ul>
    ) : null,
  };
}
