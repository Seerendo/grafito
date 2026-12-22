import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "@/app/i18n";
import { EMOJIS } from "@/domain/chat";
import { EMOJI_GROUPS, findEmojis } from "@/domain/emojis";

const RECENT = "grafito-chat-emojis";
const MAX_RECENT = 16;

/** The last ones this browser used, and the usual ones after them. */
function recent(): string[] {
  let own: unknown;
  try {
    own = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
  } catch {
    own = [];
  }
  const used = Array.isArray(own) ? own.filter((item) => typeof item === "string") : [];
  return [...new Set([...used, ...EMOJIS])].slice(0, MAX_RECENT);
}

function remember(emoji: string): void {
  try {
    localStorage.setItem(RECENT, JSON.stringify([...new Set([emoji, ...recent()])]));
  } catch {
    // Without storage there are only the usual ones.
  }
}

const WIDTH = 336;
const HEIGHT = 380;
const EDGE = 8;
const COLUMNS = 8;

/** Every emoji, by groups and with a search, next to the button that opened it. */
export default function EmojiPicker({
  from,
  at,
  label,
  onPick,
  onClose,
}: {
  /** The button that opened it: it closes it by itself, and gets the focus back. */
  from: HTMLElement;
  at: DOMRect;
  label: string;
  onPick: (emoji: string) => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [usual] = useState(recent);
  const found = useMemo(() => (query.trim() ? findEmojis(query) : null), [query]);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    box.current?.querySelector("input")?.focus();
    const away = (event: Event) => {
      const target = event.target as Node;
      if (!box.current?.contains(target) && !from.contains(target)) close.current();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [from]);
  const pick = (emoji: string) => {
    remember(emoji);
    onPick(emoji);
  };
  const height = Math.min(HEIGHT, window.innerHeight - 2 * EDGE);
  const width = Math.min(WIDTH, window.innerWidth - 2 * EDGE);
  const above = at.top - height - EDGE;
  const grid = (emojis: string[]) => (
    <div className="grid grid-cols-8">
      {emojis.map((emoji) => (
        <button
          key={emoji}
          type="button"
          data-emoji={emoji}
          onClick={() => pick(emoji)}
          className="grid aspect-square place-items-center rounded-md text-xl hover:bg-elevated focus-visible:bg-elevated"
        >
          {emoji}
        </button>
      ))}
    </div>
  );
  const title = "sticky top-0 bg-surface px-1 py-1.5 text-xs font-semibold text-muted";
  return createPortal(
    <div
      ref={box}
      role="dialog"
      data-ui="chat-emojis"
      aria-label={label}
      onKeyDown={(event) => {
        const buttons = [...(list.current?.querySelectorAll<HTMLElement>("[data-emoji]") ?? [])];
        const index = buttons.indexOf(document.activeElement as HTMLElement);
        const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS }[
          event.key
        ];
        if (event.key === "Escape") {
          onClose();
          from.focus({ preventScroll: true });
        }
        // In the search, left and right move along what is written.
        else if (step && (index >= 0 || event.key === "ArrowDown"))
          buttons[index < 0 ? 0 : Math.max(0, Math.min(buttons.length - 1, index + step))]?.focus();
        else if (event.key === "Enter" && index < 0) {
          if (found?.[0]) pick(found[0]);
        } else return;
        event.preventDefault();
        event.stopPropagation();
      }}
      className="fixed z-[1000] flex flex-col overflow-hidden rounded-lg border border-line bg-surface text-fg shadow-2xl"
      style={{
        width,
        height,
        left: Math.max(EDGE, Math.min(at.right - width, window.innerWidth - width - EDGE)),
        top: above >= EDGE ? above : Math.min(at.bottom + EDGE, window.innerHeight - height - EDGE),
      }}
    >
      <div className="shrink-0 border-b border-line p-2">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("Buscar un emoji")}
          aria-label={t("Buscar un emoji")}
          className="h-9 w-full rounded-md border border-line bg-inset px-3 text-sm outline-none"
        />
      </div>
      {found ? null : (
        <nav className="flex shrink-0 border-b border-line px-2">
          {EMOJI_GROUPS.map((group, index) => (
            <button
              key={group.name}
              type="button"
              title={t(group.name)}
              aria-label={t(group.name)}
              onClick={() =>
                list.current?.querySelector(`[data-group="${index}"]`)?.scrollIntoView()
              }
              className="grid h-9 flex-1 place-items-center rounded-md text-base hover:bg-elevated"
            >
              {group.icon}
            </button>
          ))}
        </nav>
      )}
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {found ? (
          found.length ? (
            <div className="pt-2">{grid(found)}</div>
          ) : (
            <p className="p-3 text-sm text-faint">{t("Ningún emoji se llama así.")}</p>
          )
        ) : (
          <>
            <h3 className={title}>{t("Usados")}</h3>
            {grid(usual)}
            {EMOJI_GROUPS.map((group, index) => (
              // Drawn as it is scrolled to.
              <section
                key={group.name}
                data-group={index}
                className="[contain-intrinsic-size:auto_400px] [content-visibility:auto]"
              >
                <h3 className={title}>{t(group.name)}</h3>
                {grid(group.emojis.map((item) => item.emoji))}
              </section>
            ))}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
