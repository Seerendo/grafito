import { useState, type KeyboardEvent, type ReactNode } from "react";
import { t } from "@/app/i18n";

/** One of the tabs inside of a page. */
export type Pane = {
  id: string;
  name: string;
  /** Something in it has to be looked at again. */
  wrong?: boolean;
  show: () => ReactNode;
};

/** The tabs under the head of a page: what there is to say of something, a part at a time. */
export function PaneStrip({
  label,
  panes,
  current,
  onChange,
}: {
  label: string;
  panes: readonly Pane[];
  current: string;
  onChange: (id: string) => void;
}) {
  const go = (id: string, tab: HTMLElement | null) => {
    onChange(id);
    tab?.focus();
    tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
    const body = tab?.closest("form")?.querySelector("[data-form-body]");
    if (body) body.scrollTop = 0;
  };
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    const at = panes.findIndex(({ id }) => id === current);
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: panes.length - 1 }[
      event.key
    ];
    if (next === undefined) return;
    event.preventDefault();
    const one = panes[(next + panes.length) % panes.length]!;
    go(one.id, event.currentTarget.querySelector<HTMLElement>(`[data-pane="${one.id}"]`));
  };
  return (
    <div
      role="tablist"
      aria-label={label}
      data-ui="panes"
      onKeyDown={keys}
      className="flex shrink-0 overflow-x-auto border-b border-line bg-surface px-2"
    >
      {panes.map(({ id, name, wrong }) => (
        <button
          key={id}
          type="button"
          role="tab"
          data-pane={id}
          aria-selected={id === current}
          tabIndex={id === current ? 0 : -1}
          onClick={(event) => go(id, event.currentTarget)}
          className="flex h-11 shrink-0 items-center gap-2 rounded-none! border-b-2 border-transparent px-3 text-sm whitespace-nowrap text-muted hover:text-fg aria-selected:border-accent aria-selected:font-medium aria-selected:text-fg"
        >
          {name}
          {wrong ? (
            <span
              role="img"
              aria-label={t("Hay algo que revisar")}
              className="size-2 rounded-full bg-danger"
            />
          ) : null}
        </button>
      ))}
    </div>
  );
}

/** The one in sight. Those that were seen stay, with what was being written in them. */
export function PaneBody({ panes, current }: { panes: readonly Pane[]; current: string }) {
  const [seen, setSeen] = useState([current]);
  if (!seen.includes(current)) setSeen([...seen, current]);
  return panes
    .filter(({ id }) => id === current || seen.includes(id))
    .map(({ id, name, show }) => (
      <div
        key={id}
        role="tabpanel"
        aria-label={name}
        data-pane-body={id}
        hidden={id !== current}
        className="space-y-4"
      >
        {show()}
      </div>
    ));
}
