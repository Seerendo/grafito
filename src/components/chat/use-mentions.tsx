import { useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useChatLive } from "@/app/chat/live";
import { findPeople, type Person } from "@/app/chat/mentions";
import { t } from "@/app/i18n";
import { EVERYBODY, type Conversation } from "@/domain/chat";
import { Avatar } from "./Avatar";

/** What is being written after an @, up to the cursor: a name has at most a few words. */
const WRITING = /(?:^|[^\p{L}\p{N}@])@((?:[\p{L}\p{N}._'-]+ ?){0,3})$/u;

type Open = { at: number; people: Person[]; index: number };

/** The list of people that opens over the field when an @ is written. */
export function useMentions(
  conversation: Pick<Conversation, "id" | "kind">,
  field: RefObject<HTMLTextAreaElement | null>,
  onPick: (at: number, person: Person) => void,
) {
  const [open, setOpen] = useState<Open | null>(null);
  const me = useChatLive((state) => state.me);
  const list = useId();
  const turn = useRef(0);
  /** Chosen, or closed with Escape: not again for the same @. */
  const refused = useRef(-1);
  const close = () => {
    turn.current += 1;
    setOpen(null);
  };
  const look = () => {
    if (conversation.kind === "direct") return;
    const element = field.current;
    const cursor = element?.selectionStart ?? 0;
    const query =
      element && element.selectionEnd === cursor
        ? WRITING.exec(element.value.slice(0, cursor))?.[1]
        : undefined;
    if (query === undefined) {
      refused.current = -1;
      if (open) close();
      return;
    }
    const at = cursor - query.length - 1;
    if (refused.current === at) return;
    const mine = ++turn.current;
    void findPeople(conversation, query.trimEnd(), me).then((people) => {
      if (turn.current !== mine) return;
      setOpen((old) =>
        people.length
          ? { at, people, index: old?.at === at ? old.index % people.length : 0 }
          : null,
      );
    });
  };
  const pick = (person: Person) => {
    if (!open) return;
    refused.current = open.at;
    close();
    onPick(open.at, person);
  };
  /** True when the key was for the list. */
  const onKey = (event: KeyboardEvent): boolean => {
    if (!open || event.nativeEvent.isComposing) return false;
    const { people, index } = open;
    const step = { ArrowDown: 1, ArrowUp: people.length - 1 }[event.key];
    if (step) setOpen({ ...open, index: (index + step) % people.length });
    else if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab")
      pick(people[index]!);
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
        data-ui="chat-people"
        aria-label={t("Mencionar a alguien")}
        className="absolute bottom-full left-0 z-20 mb-1 max-h-72 w-80 max-w-full overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-xl"
      >
        {open.people.map((person, index) => (
          <li
            key={person.id}
            id={`${list}-${index}`}
            role="option"
            aria-selected={index === open.index}
            // The field keeps the cursor.
            onMouseDown={(event) => {
              event.preventDefault();
              pick(person);
            }}
            className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-elevated aria-selected:bg-elevated"
          >
            {person.id === EVERYBODY ? (
              <span className="grid size-7 shrink-0 place-items-center text-muted">@</span>
            ) : (
              <Avatar id={person.id} name={person.name} className="size-7 text-xs" />
            )}
            <span className="truncate text-fg">{person.name}</span>
            <span className="ml-auto truncate text-xs text-faint">
              {person.id === EVERYBODY ? t("Avisa a todo el grupo") : person.loginName}
            </span>
          </li>
        ))}
      </ul>
    ) : null,
  };
}
