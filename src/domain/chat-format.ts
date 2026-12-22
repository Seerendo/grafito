import { linkPieces, type ChatMention } from "./chat.ts";

/**
 * How a message is written: **bold**, *italic* or _italic_, __underlined__, ~~struck~~, `code`,
 * a block between three backticks and lines that start with «> ». What does not close, or is in
 * the middle of a word as in snake_case, is left as it was typed.
 */

export type Mark = "bold" | "italic" | "underline" | "strike";

export type Node =
  | { type: "text"; text: string }
  | { type: Mark; inside: Node[] }
  | { type: "code"; text: string }
  | { type: "block"; text: string; language: string }
  | { type: "quote"; inside: Node[] }
  | { type: "link"; text: string; href: string }
  | { type: "mention"; id: string; text: string };

export const FENCE = "```";
/** Marks inside marks; nobody writes more, and it keeps the work small. */
const DEEP = 6;

/** The longest first: «__» is not two «_». */
const MARKS: readonly { sign: string; mark: Mark; whole: boolean }[] = [
  { sign: "**", mark: "bold", whole: false },
  { sign: "~~", mark: "strike", whole: false },
  { sign: "__", mark: "underline", whole: true },
  { sign: "*", mark: "italic", whole: true },
  { sign: "_", mark: "italic", whole: true },
];

const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);
const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);

/** Where the text between two of `sign` ends, when what starts at `from` is one; -1 if not. */
function closing(text: string, from: number, sign: string, whole: boolean): number {
  const start = from + sign.length;
  if (isSpace(text[start]) || (whole && isWord(text[from - 1]))) return -1;
  for (let at = text.indexOf(sign, start); at !== -1; at = text.indexOf(sign, at + 1)) {
    // «***»: the last ones close, so that what is inside closes before.
    let run = at;
    while (text[run] === sign[0]) run += 1;
    if (sign.length === 1 && run - at === 2) {
      // The other mark, of two signs, is inside this one.
      at = run - 1;
      continue;
    }
    const end = run - sign.length;
    if (end > start && !isSpace(text[end - 1]) && !(whole && isWord(text[run]))) return end;
    at = run - 1;
  }
  return -1;
}

const pushText = (nodes: Node[], text: string) => {
  if (!text) return;
  const last = nodes.at(-1);
  if (last?.type === "text") last.text += text;
  else nodes.push({ type: "text", text });
};

/** Text without marks: the people mentioned in it. */
function people(nodes: Node[], text: string, mentions: readonly ChatMention[]): void {
  let from = 0;
  let at = mentions.length ? text.indexOf("@") : -1;
  while (at !== -1) {
    const found = mentions.find(
      ({ name }) => text.startsWith(name, at + 1) && !isWord(text[at + 1 + name.length]),
    );
    if (found && !isWord(text[at - 1])) {
      pushText(nodes, text.slice(from, at));
      from = at + 1 + found.name.length;
      nodes.push({ type: "mention", id: found.id, text: `@${found.name}` });
    }
    at = text.indexOf("@", Math.max(from, at + 1));
  }
  pushText(nodes, text.slice(from));
}

function inline(text: string, mentions: readonly ChatMention[], deep = 0): Node[] {
  const nodes: Node[] = [];
  let plain = 0;
  let at = 0;
  const flush = (to: number) => people(nodes, text.slice(plain, to), mentions);
  /** Signs known not to close from here on. */
  const open = new Set<string>();
  while (at < text.length) {
    const char = text[at]!;
    if (char === "`") {
      const end = text.indexOf("`", at + 1);
      const code = text.slice(at + 1, Math.max(end, at + 1));
      if (code.trim() && !code.includes("\n")) {
        flush(at);
        nodes.push({ type: "code", text: code });
        plain = at = end + 1;
        continue;
      }
    } else if ((char === "h" || char === "H") && /^https?:\/\//i.test(text.slice(at, at + 8))) {
      const word = /^\S+/.exec(text.slice(at))![0];
      const piece = linkPieces(word)[0];
      if (piece?.href) {
        flush(at);
        nodes.push({ type: "link", text: piece.text, href: piece.href });
        plain = at = at + piece.text.length;
        continue;
      }
    } else if (deep < DEEP && (char === "*" || char === "_" || char === "~")) {
      const found = MARKS.find(({ sign }) => text.startsWith(sign, at));
      if (found && !open.has(found.sign)) {
        const { sign, mark, whole } = found;
        const end = closing(text, at, sign, whole);
        if (end !== -1) {
          flush(at);
          const inside = inline(text.slice(at + sign.length, end), mentions, deep + 1);
          nodes.push({ type: mark, inside });
          plain = at = end + sign.length;
          continue;
        }
        if (text.indexOf(sign, at + sign.length) === -1) open.add(sign);
      }
      while (text[at + 1] === char) at += 1;
    }
    at += 1;
  }
  flush(text.length);
  return nodes;
}

/** Text between blocks of code: its quotes apart. */
function lines(nodes: Node[], text: string, mentions: readonly ChatMention[]): void {
  if (!text) return;
  let plain: string[] = [];
  let quoted: string[] = [];
  const flush = () => {
    if (quoted.length) {
      nodes.push({ type: "quote", inside: inline(quoted.join("\n"), mentions) });
      quoted = [];
    } else if (plain.length) {
      nodes.push(...inline(plain.join("\n"), mentions));
      plain = [];
    }
  };
  for (const line of text.split("\n")) {
    const isQuote = line.startsWith("> ");
    if (isQuote ? plain.length : quoted.length) flush();
    if (isQuote) quoted.push(line.slice(2));
    else plain.push(line);
  }
  flush();
}

export function parseMessage(text: string, mentions: readonly ChatMention[] = []): Node[] {
  const nodes: Node[] = [];
  // The longest name first: «@Ana María» is not «@Ana».
  const named = [...mentions].sort((a, b) => b.name.length - a.name.length);
  let from = 0;
  for (;;) {
    const start = text.indexOf(FENCE, from);
    const end = start === -1 ? -1 : text.indexOf(FENCE, start + 3);
    if (end === -1) break;
    const inside = text.slice(start + 3, end);
    const [, language = "", code = ""] = /^(?:([\w+#.-]{1,20})?[ \t]*\r?\n)?([^]*)$/.exec(inside)!;
    if (code.trim()) {
      // The line breaks next to a block are the block's.
      lines(nodes, text.slice(from, start).replace(/\n$/, ""), named);
      nodes.push({ type: "block", language: language.toLowerCase(), text: code.trimEnd() });
      from = end + 3;
      if (text[from] === "\n") from += 1;
    } else {
      lines(nodes, text.slice(from, end + 3), named);
      from = end + 3;
    }
  }
  lines(nodes, text.slice(from), named);
  return nodes;
}

const say = (nodes: readonly Node[]): string =>
  nodes
    .map((node) =>
      "inside" in node
        ? say(node.inside) + (node.type === "quote" ? "\n" : "")
        : node.type === "block"
          ? `\n${node.text}\n`
          : node.text,
    )
    .join("");

/** What it says without its marks, for one line of a list or a notice. */
export const plainOf = (text: string): string =>
  /[*_~`>]/.test(text) ? say(parseMessage(text)).trim() : text;

/** The cursor is in a block of code that has not been closed. */
export const inBlock = (text: string, cursor: number): boolean =>
  text.slice(0, cursor).split(FENCE).length % 2 === 0;
