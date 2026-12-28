import { findRefs, type Ref } from "../projects/refs.ts";
import { parseEmail } from "./email.ts";

/**
 * What a mail that reaches a queue of the service desk is: whether a machine wrote it, whether its
 * sender is who they say, what it answers and what is new in it. Headers and bodies are written by
 * whoever sends them: nothing here believes one that is not of the queue's own mail server.
 */

/** Each header as it came, unfolded, the top one first. */
export type Headers = readonly { key: string; value: string }[];

export function readHeaders(raw: string): Headers {
  return raw
    .replace(/\r?\n[ \t]+/g, " ")
    .split(/\r?\n/)
    .flatMap((line) => {
      const at = line.indexOf(":");
      return at > 0
        ? [{ key: line.slice(0, at).trim().toLowerCase(), value: line.slice(at + 1).trim() }]
        : [];
    });
}

const allOf = (headers: Headers, key: string) =>
  headers.filter((one) => one.key === key).map((one) => one.value);

/** A mail no person wrote: answering it, or making a ticket of it, is how loops start. */
export function isAutomatic(headers: Headers, from: string): boolean {
  const has = (key: string) => allOf(headers, key).length > 0;
  const says = (key: string, pattern: RegExp) => allOf(headers, key).some((v) => pattern.test(v));
  return (
    allOf(headers, "auto-submitted").some((value) => !/^no\b/i.test(value)) ||
    says("precedence", /^(bulk|junk|list|auto_reply)\b/i) ||
    says("return-path", /^<\s*>$/) ||
    says("content-type", /^multipart\/report\b/i) ||
    has("list-id") ||
    has("x-autoreply") ||
    has("x-autorespond") ||
    /^(mailer-daemon|postmaster)@/i.test(from)
  );
}

/**
 * Whether the queue's own server checked that the mail is of the domain it says. Only the top
 * Authentication-Results counts, and only with that server's name: those below may be forged.
 */
export function isVerified(headers: Headers, authserv: string, from: string): boolean {
  const domain = from.split("@")[1]?.toLowerCase();
  if (!authserv || !domain || allOf(headers, "from").length !== 1) return false;
  // What is between quotes or parentheses may be the sender's own words.
  const top = allOf(headers, "authentication-results")[0]
    ?.replace(/"(?:[^"\\]|\\.)*"/g, "")
    .replace(/\([^()]*\)/g, "");
  const [server = "", ...results] = (top ?? "").toLowerCase().split(";");
  if (server.trim().split(/\s+/)[0] !== authserv.toLowerCase()) return false;
  const of = (method: string) =>
    results.map((one) => one.trim()).filter((one) => new RegExp(`^${method}\\s*=`).test(one));
  const passed = (result: string, method: string) =>
    new RegExp(`^${method}\\s*=\\s*pass(\\s|$)`).test(result);
  const dmarc = of("dmarc");
  if (dmarc.length)
    return dmarc.every(
      (one) => passed(one, "dmarc") && /\sheader\.from\s*=\s*(\S+)/.exec(one)?.[1] === domain,
    );
  return of("dkim").some((one) => {
    const signer = /\sheader\.(?:d|i)\s*=\s*(?:\S*@)?(\S+)/.exec(one)?.[1];
    return passed(one, "dkim") && (signer === domain || domain.endsWith(`.${signer}`));
  });
}

/** Who wrote it, when it says so once and well. */
export const senderOf = (address: string | undefined): string | null => parseEmail(address ?? "");

/** The reference that our mails carry in their subject: `[ABC-0042]`. */
export function refOf(subject: string): Ref | null {
  const inside = /\[([^[\]]{1,40})\]/.exec(subject)?.[1];
  const found = inside && findRefs(inside)[0];
  return found ? { code: found.code, number: found.number } : null;
}

/** The subject as a title: one line, without what mail programs put before it. */
export function titleOf(subject: string): string {
  const title = subject
    .replace(/\s+/g, " ")
    .replace(/^(\s*(re|rv|fw|fwd|aw|wg|tr)(\[\d+\])?\s*:\s*)+/i, "")
    .trim();
  return title.slice(0, 500);
}

/** Written at the top of what we send: what is under it in an answer is ours. */
export const CUT = "##- Responde por encima de esta línea · Reply above this line -##";

/**
 * What is new in an answer: what is above our line, without the «On … wrote:» that a mail program
 * puts there. With no line of ours, only the quoted lines at the end go; in doubt, all is kept.
 */
export function newText(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const cut = lines.findIndex((line) => line.includes(CUT.slice(0, 30)));
  let end = cut < 0 ? lines.length : cut;
  const blankOr = (test: (line: string) => boolean) => {
    while (end > 0 && (!lines[end - 1]!.trim() || test(lines[end - 1]!))) end -= 1;
  };
  blankOr((line) => /^\s*>/.test(line));
  // Mail programs break that line in two when it is long.
  if (end < lines.length)
    for (const many of [1, 2, 3]) {
      const said = lines
        .slice(Math.max(0, end - many), end)
        .join(" ")
        .trim();
      if (
        /^(el|on|em|le|am|a las)\b.*\d.*(escribió|wrote|escreveu|a écrit|schrieb)\s*:$/i.test(said)
      ) {
        end = Math.max(0, end - many);
        break;
      }
    }
  blankOr(() => false);
  return lines.slice(0, end).join("\n").trim() || text.trim();
}
