import type { RefObject } from "react";
import { useLive } from "@/app/live";
import { findPeople, type Person } from "@/app/chat/mentions";
import { t } from "@/app/i18n";
import { EVERYBODY, type Conversation } from "@/domain/chat";
import { Avatar } from "@/components/ui/Avatar";
import { useWritten } from "./use-written";

/** What is being written after an @, up to the cursor: a name has at most a few words. */
const WRITING = /(?:^|[^\p{L}\p{N}@])@((?:[\p{L}\p{N}._'-]+ ?){0,3})$/u;

/** The list of people that opens over the field when an @ is written. */
export function useMentions(
  conversation: Pick<Conversation, "id" | "kind">,
  field: RefObject<HTMLTextAreaElement | null>,
  onPick: (at: number, person: Person) => void,
) {
  const me = useLive((state) => state.me);
  return useWritten<Person>({
    field,
    writing: WRITING,
    find: (query) => findPeople(conversation, query, me),
    onPick,
    keyOf: (person) => person.id,
    label: t("Mencionar a alguien"),
    ui: "chat-people",
    off: conversation.kind === "direct",
    row: (person) => (
      <>
        {person.id === EVERYBODY ? (
          <span className="grid size-7 shrink-0 place-items-center text-muted">@</span>
        ) : (
          <Avatar id={person.id} name={person.name} className="size-7 text-xs" />
        )}
        <span className="truncate text-fg">{person.name}</span>
        <span className="ml-auto truncate text-xs text-faint">
          {person.id === EVERYBODY ? t("Avisa a todo el grupo") : person.loginName}
        </span>
      </>
    ),
  });
}
