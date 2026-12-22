import { SmilePlus } from "lucide-react";
import type { MouseEvent } from "react";
import { t } from "@/app/i18n";
import type { ChatMessage } from "@/domain/chat";

/** Under a message: each reaction, how many put it and who; and the button for another. */
export function Reactions({
  message,
  onReact,
  onPick,
}: {
  message: ChatMessage;
  onReact: (message: ChatMessage, emoji: string, on: boolean) => void;
  onPick: (event: MouseEvent, message: ChatMessage) => void;
}) {
  return (
    <span data-ui="chat-reactions" className="mt-1 flex flex-wrap gap-1">
      {message.reactions?.map(({ emoji, count, mine, names }) => {
        const who = names.join(", ") + (count > names.length ? ` (+${count - names.length})` : "");
        return (
          <button
            key={emoji}
            type="button"
            aria-pressed={mine}
            aria-label={`${emoji} ${count}: ${who}`}
            title={who}
            onClick={() => onReact(message, emoji, !mine)}
            className={`flex h-6 items-center gap-1 rounded-full border px-2 text-xs ${mine ? "border-accent bg-accent/15 text-fg" : "border-line bg-elevated text-muted hover:border-faint"}`}
          >
            <span>{emoji}</span>
            {count}
          </button>
        );
      })}
      <button
        type="button"
        title={t("Reaccionar")}
        aria-label={t("Añadir otra reacción")}
        onClick={(event) => onPick(event, message)}
        className="grid h-6 w-8 place-items-center rounded-full border border-line bg-elevated text-faint hover:text-fg"
      >
        <SmilePlus className="size-3.5" />
      </button>
    </span>
  );
}
