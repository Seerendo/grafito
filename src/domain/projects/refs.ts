/**
 * How a work package is called: the code of its project and its number, `MPI-0042`. A code is one
 * of the whole installation and is never given again, so what a commit or a mail says keeps
 * leading to the same package.
 */

/** The code of a project: a capital letter and up to nine more letters or digits. */
export const CODE = /^[A-Z][A-Z0-9]{1,9}$/;
const MAX_CODE = 10;
/** Digits shown at least; a longer number is written whole. */
const DIGITS = 4;
/** References of one text that are looked up. */
export const MAX_REFS = 50;

export type Ref = { code: string; number: number };
/** A reference with its place in the text, to turn it into a link. */
export type Mention = Ref & { index: number; text: string };

export const isCode = (text: string): boolean => CODE.test(text);

/** A code as it is being typed: capitals, no accents, and only what a code may have. */
export function cleanCode(text: string): string {
  return plain(text)
    .replace(/[^A-Z0-9]/g, "")
    .replace(/^\d+/, "")
    .slice(0, MAX_CODE);
}

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();

export function formatRef(code: string, number: number): string {
  return `${code}-${String(number).padStart(DIGITS, "0")}`;
}

/** Up to 15 digits: every such number is exact in JavaScript. */
function refOf(code: string, digits: string): Ref | null {
  const ref = { code: code.toUpperCase(), number: Number(digits) };
  return ref.number > 0 ? ref : null;
}

/** What somebody wrote to open a package: `MPI-0042`, `mpi-42`. Null if it is something else. */
export function parseRef(text: string): Ref | null {
  const match = /^([A-Za-z][A-Za-z0-9]{1,9})-(\d{1,15})$/.exec(text.trim());
  return match && refOf(match[1], match[2]);
}

/**
 * The references in a commit, a message or a note, in their order. With the codes that exist,
 * capitals do not matter; without them only capitals count, or «sha-256» would be one, and
 * whoever calls still has to drop those that lead nowhere («UTF-8»).
 */
export function findRefs(text: string, codes?: ReadonlySet<string>): Mention[] {
  const found: Mention[] = [];
  // A hyphen before is fine: branches are called «fix-mpi-42».
  const pattern = /(?<![\p{L}\p{N}_])([A-Za-z][A-Za-z0-9]{1,9})-(\d{1,15})(?![\p{L}\p{N}_])/gu;
  for (const match of text.matchAll(pattern)) {
    const ref = refOf(match[1], match[2]);
    if (!ref || !(codes ? codes.has(ref.code) : isCode(match[1]))) continue;
    found.push({ ...ref, index: match.index, text: match[0] });
  }
  return found;
}

/** The same, each package once and with a limit: what is asked to the database. */
export function refsIn(text: string, codes?: ReadonlySet<string>, limit = MAX_REFS): Ref[] {
  const refs = new Map<string, Ref>();
  for (const { code, number } of findRefs(text, codes)) {
    if (refs.size >= limit) break;
    refs.set(formatRef(code, number), { code, number });
  }
  return [...refs.values()];
}

/** Words that give no letter to a code, in Spanish and in English. */
const SMALL = new Set(
  "A AL AND CON DE DEL E EL EN FOR LA LAS LO LOS O OF PARA POR THE TO U UN UNA Y".split(" "),
);

/**
 * A free code for a project from its name: the initials of several words («Migración de la
 * Plataforma Institucional», MPI), or the start of a single one («Grafito», GRAF). If it was
 * used, it takes a number. `taken` are all the codes ever used.
 */
export function proposeCode(name: string, taken: ReadonlySet<string> = new Set()): string {
  const all = plain(name).match(/[A-Z0-9]+/g) ?? [];
  const big = all.filter((word) => !SMALL.has(word));
  const words = big.length ? big : all;
  const letters =
    words.length === 1
      ? cleanCode(words[0]).slice(0, 4)
      : cleanCode(words.map((word) => (/^\d/.test(word) ? word : word[0])).join(""));
  // A name with no letter of ours («プロジェクト», «2027»).
  const base = isCode(letters) ? letters : "PRY";
  let code = base;
  for (let n = 2; taken.has(code); n++) code = base.slice(0, MAX_CODE - `${n}`.length) + n;
  return code;
}

/** What is code, a link or an address already is left as it is. */
const APART = /(```[\s\S]*?(?:```|$)|`[^`\n]*`|!?\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+)/;

/** The packages a text names, as links. */
export function withRefs(source: string, known: ReadonlySet<string>): string {
  if (!known.size) return source;
  return source
    .split(APART)
    .map((part, index) => {
      if (index % 2) return part;
      let out = "";
      let at = 0;
      for (const found of findRefs(part, known)) {
        out += `${part.slice(at, found.index)}[${found.text}](/projects?work=${formatRef(found.code, found.number)})`;
        at = found.index + found.text.length;
      }
      return out + part.slice(at);
    })
    .join("");
}
