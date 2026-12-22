import { EVERYBODY, type ChatMention, type Conversation } from "@/domain/chat";
import { t } from "@/app/i18n";
import { chatMembers } from "@/server/chat.functions";

/** Who can be named with @ in a conversation, asked for when the first @ is written. */

export type Person = ChatMention & { loginName: string };

const SHOWN = 8;
/** Asked again after this: people join and leave. */
const FRESH_MS = 60_000;

type Known = { at: number; all: Promise<{ people: Person[]; whole: boolean }>; seen: Person[] };
const known = new Map<string, Known>();

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const ask = async (conversationId: string, query = "") => {
  const answer = await chatMembers({ data: { conversationId, query } }).catch(() => null);
  if (!answer?.ok) return null;
  const people = answer.members.map(({ id, name, loginName }) => ({ id, name, loginName }));
  return { people, total: answer.total };
};

function knownOf(id: string): Known {
  const old = known.get(id);
  if (old && Date.now() - old.at < FRESH_MS) return old;
  const all = ask(id).then((answer) => {
    // Failed: the next letter tries again.
    if (!answer) known.delete(id);
    return { people: answer?.people ?? [], whole: !answer || answer.people.length >= answer.total };
  });
  const item: Known = { at: Date.now(), all, seen: old?.seen ?? [] };
  void all.then(({ people }) => remember(item, people));
  known.set(id, item);
  return item;
}

/** Chosen last, first: of two people with one name, it is the one that was picked. */
function remember(item: Known, people: Person[], first = false): void {
  const others = item.seen.filter((one) => !people.some((other) => other.id === one.id));
  item.seen = first ? [...people, ...others] : [...others, ...people];
}

/** The people for what is written after an @. */
export async function findPeople(
  { id, kind }: Pick<Conversation, "id" | "kind">,
  query: string,
  me: string,
): Promise<Person[]> {
  const item = knownOf(id);
  const { people, whole } = await item.all;
  let found = people;
  const words = plain(query);
  if (!whole && query) {
    found = (await ask(id, query))?.people ?? [];
    remember(item, found);
  }
  const everybody: Person = { id: EVERYBODY, name: t("todos"), loginName: "" };
  return [...(kind === "group" ? [everybody] : []), ...found]
    .filter((one) => one.id !== me && one.name)
    .map((one) => {
      const name = plain(one.name);
      const rank = name.startsWith(words)
        ? 0
        : name.includes(` ${words}`) || plain(one.loginName).startsWith(words)
          ? 1
          : name.includes(words)
            ? 2
            : 3;
      return { one, rank };
    })
    .filter(({ rank }) => rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, SHOWN)
    .map(({ one }) => one);
}

export function pickPerson(conversationId: string, person: Person): void {
  remember(knownOf(conversationId), [person], true);
}

/** Who a text names: `also` are those it named already, when it is one being changed. */
export function mentionsIn(
  conversationId: string,
  text: string,
  also: readonly ChatMention[] = [],
): ChatMention[] {
  if (!text.includes("@")) return [];
  const found = new Map<string, ChatMention>();
  for (const { id, name } of [...also, ...(known.get(conversationId)?.seen ?? [])])
    if (name && !found.has(name) && text.includes(`@${name}`)) found.set(name, { id, name });
  return [...found.values()].slice(0, 50);
}
