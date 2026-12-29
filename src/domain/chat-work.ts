import type { ChatMention } from "./chat.ts";
import { parseMessage, type Node } from "./chat-format.ts";
import { refsIn, formatRef } from "./projects/refs.ts";

/** The packages a message names: worked out in the browser, which is who can read it. */

/** Cards under one message; the rest stay as links in its text. */
export const MOST_CARDS = 3;

const said = (nodes: readonly Node[]): string =>
  nodes
    .map((node) => {
      if (node.type === "text") return node.text;
      // An example in code, or an address, is not talking about the package.
      if (node.type === "code" || node.type === "block" || node.type === "link") return "\n";
      if (node.type === "mention") return "\n";
      return said(node.inside);
    })
    .join("");

export function namedIn(
  text: string,
  mentions: readonly ChatMention[] | undefined,
  codes: ReadonlySet<string>,
): string[] {
  if (!codes.size || !text.includes("-")) return [];
  return refsIn(said(parseMessage(text, mentions)), codes, MOST_CARDS).map((ref) =>
    formatRef(ref.code, ref.number),
  );
}

const MOST_TITLE = 120;
/** A package from what was said: its first line is the title, and the whole, if there is more, stays below. */
export function draftOf(plain: string): { title: string; description: string } {
  const text = plain.trim();
  const first = text.split("\n", 1)[0]!.trim();
  const letters = [...first];
  if (letters.length <= MOST_TITLE)
    return { title: first, description: first === text ? "" : text };
  const cut = letters.slice(0, MOST_TITLE - 1).join("");
  return { title: `${cut.replace(/\s+\S*$/, "") || cut}…`, description: text };
}
