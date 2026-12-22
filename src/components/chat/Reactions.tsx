import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { t } from "@/app/i18n";
import { EMOJIS, type ChatMessage, type Emoji } from "@/domain/chat";

/** Under a message: each reaction, how many put it and who. */
export function Reactions({
  message,
  onReact,
}: {
  message: ChatMessage;
  onReact: (message: ChatMessage, emoji: Emoji, on: boolean) => void;
}) {
  return (
    <span data-ui="chat-reactions" className="mt-1 flex max-w-[85%] flex-wrap gap-1">
      {message.reactions?.map(({ emoji, count, mine, names }) => {
        const who = names.join(", ") + (count > names.length ? ` (+${count - names.length})` : "");
        return (
          <button
            key={emoji}
            type="button"
            aria-pressed={mine}
            aria-label={`${emoji} ${count}: ${who}`}
            title={who}
            onClick={() => onReact(message, emoji as Emoji, !mine)}
            className={`flex h-7 items-center gap-1 rounded-full border px-2 text-xs ${mine ? "border-accent bg-accent/15 text-fg" : "border-line text-muted hover:bg-elevated"}`}
          >
            <span>{emoji}</span>
            {count}
          </button>
        );
      })}
    </span>
  );
}

const SIZE = 40;
const EDGE = 8;

/** The ones there are to choose from, over the button that opened it. */
export function EmojiMenu({
  x,
  y,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  onPick: (emoji: Emoji) => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector("button")?.focus();
    const away = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const width = Math.min(EMOJIS.length * SIZE + 10, window.innerWidth - 2 * EDGE);
  return createPortal(
    <div
      ref={box}
      role="menu"
      data-ui="chat-emojis"
      aria-label={t("Reaccionar")}
      onKeyDown={(event) => {
        const buttons = [...(box.current?.querySelectorAll("button") ?? [])];
        const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (event.key === "Escape") onClose();
        else if (step) {
          const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
          buttons[(at + step + buttons.length) % buttons.length]?.focus();
        } else return;
        event.preventDefault();
        event.stopPropagation();
      }}
      className="fixed z-[1000] flex flex-wrap rounded-xl border border-line bg-surface p-1 shadow-2xl"
      style={{
        width,
        left: Math.max(EDGE, Math.min(x - width / 2, window.innerWidth - width - EDGE)),
        top: Math.max(EDGE, y - SIZE - 16),
      }}
    >
      {EMOJIS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          role="menuitem"
          aria-label={emoji}
          onClick={() => onPick(emoji)}
          className="grid size-10 place-items-center rounded-lg text-xl hover:bg-elevated focus-visible:bg-elevated"
        >
          {emoji}
        </button>
      ))}
    </div>,
    document.body,
  );
}
