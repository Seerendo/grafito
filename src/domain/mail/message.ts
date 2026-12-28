/**
 * Pure helpers for mail: folder roles, snippets, safe file names, the Markdown of an archived
 * message, list cursors and the reconciliation of a folder. Relative imports allow direct Node
 * tests.
 */

export type MailAddress = { name: string; address: string };

export type SpecialUse =
  "inbox" | "sent" | "drafts" | "archive" | "junk" | "trash" | "all" | "flagged" | "";

const NAMES: [RegExp, SpecialUse][] = [
  [/^(inbox|bandeja de entrada)$/i, "inbox"],
  [
    /^(sent|sent items|sent mail|sent messages|enviados|elementos enviados|mensajes enviados)$/i,
    "sent",
  ],
  [/^(drafts|draft|borradores)$/i, "drafts"],
  [/^(archive|archives|archivo|archivados|archived)$/i, "archive"],
  [/^(junk|spam|junk e-?mail|correo no deseado|no deseado|bulk mail)$/i, "junk"],
  [/^(trash|deleted|deleted items|deleted messages|bin|papelera|elementos eliminados)$/i, "trash"],
  [/^(all mail|todos)$/i, "all"],
  [/^(starred|flagged|destacados)$/i, "flagged"],
];

const FLAGS: Record<string, SpecialUse> = {
  "\\inbox": "inbox",
  "\\sent": "sent",
  "\\drafts": "drafts",
  "\\archive": "archive",
  "\\junk": "junk",
  "\\trash": "trash",
  "\\all": "all",
  // Gmail's Important is a view over other folders, like All Mail.
  "\\important": "all",
  "\\flagged": "flagged",
};

/**
 * A folder's role from what the server declares (RFC 6154 special-use) or, failing that, from
 * its last path segment. Names are only a fallback: servers name folders in many languages.
 */
export function specialUseOf(
  path: string,
  declared: string | null | undefined,
  delimiter = "/",
): SpecialUse {
  const flag = declared ? FLAGS[declared.toLowerCase()] : undefined;
  if (flag) return flag;
  if (path.toUpperCase() === "INBOX") return "inbox";
  const leaf = path.split(delimiter).pop() ?? path;
  for (const [pattern, use] of NAMES) if (pattern.test(leaf.trim())) return use;
  return "";
}

/** What these hold is not for reading. */
const UNSEEN = new Set(["script", "style", "head", "title"]);
const BREAKS = /^(?:br|\/(?:p|div|li|tr|h[1-6]|blockquote))$/;

/**
 * HTML without its tags. In one pass and never looking back: whoever writes a mail chooses what is
 * in it, and tags that are never closed must not cost more than the others.
 */
function withoutTags(html: string): string {
  const out: string[] = [];
  const unclosed = new Set<string>();
  let at = 0;
  for (;;) {
    const open = html.indexOf("<", at);
    const end = open < 0 ? -1 : html.indexOf(">", open + 1);
    if (end < 0) break;
    out.push(html.slice(at, open));
    at = end + 1;
    const name = /^\/?[a-z][a-z0-9]*/i.exec(html.slice(open + 1, Math.min(end, open + 20)))?.[0];
    const tag = name?.toLowerCase() ?? "";
    if (UNSEEN.has(tag) && !unclosed.has(tag)) {
      const close = new RegExp(`</${tag}\\s*>`, "gi");
      close.lastIndex = at;
      if (close.exec(html)) at = close.lastIndex;
      else unclosed.add(tag);
    }
    out.push(BREAKS.test(tag) ? "\n" : end === open + 1 ? "<>" : " ");
  }
  out.push(html.slice(at));
  return out.join("");
}

/** Plain text from HTML, for snippets and search when a message has no text part. */
export function htmlToText(html: string): string {
  return withoutTags(html)
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d{1,7});/g, (_, code: string) => String.fromCodePoint(Number(code) % 0x110000))
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n\s*\n\s*/g, "\n\n")
    .trim();
}

/** The first words of a message, without quoted replies. */
export function snippetOf(text: string, max = 200): string {
  const lines = text
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith(">"))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return lines.length > max ? `${lines.slice(0, max - 1).trimEnd()}…` : lines;
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/**
 * A file name safe to store and to show: no directories, control characters or reserved names,
 * at most 180 characters, keeping the extension.
 */
export function safeFileName(name: string, fallback = "adjunto"): string {
  let clean = (name.split(/[\\/]/).pop() ?? "")
    .normalize("NFC")
    // Control characters are not allowed in a file name, and would hide its real end.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "")
    .replace(/^\.+/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean || RESERVED.test(clean)) clean = fallback;
  if (clean.length > 180) {
    const dot = clean.lastIndexOf(".");
    const extension = dot > 0 && clean.length - dot <= 12 ? clean.slice(dot) : "";
    clean = clean.slice(0, 180 - extension.length) + extension;
  }
  return clean;
}

const RISKY = new Set([
  "exe",
  "scr",
  "com",
  "bat",
  "cmd",
  "pif",
  "msi",
  "msp",
  "vbs",
  "vbe",
  "js",
  "jse",
  "wsf",
  "wsh",
  "ps1",
  "psm1",
  "hta",
  "cpl",
  "jar",
  "lnk",
  "reg",
  "dll",
  "sys",
  "iso",
  "img",
  "vhd",
  "vhdx",
  "app",
  "dmg",
  "pkg",
  "sh",
  "apk",
]);

/** An executable or a disk image: shown with a warning, never previewed. */
export function riskyAttachment(name: string): boolean {
  const extension = name.toLowerCase().split(".").pop() ?? "";
  return RISKY.has(extension) || /\.(pdf|docx?|xlsx?|jpg|png|txt)\s*\.\w+$/i.test(name);
}

export function formatAddress(item: MailAddress): string {
  if (!item.name || item.name === item.address) return item.address;
  return `${item.name} <${item.address}>`;
}

/** Markdown escaping for text taken from a message header. */
function inline(text: string): string {
  return text.replace(/[\\`*_[\]<>|#]/g, (char) => `\\${char}`).replace(/\s+/g, " ");
}

export type ArchiveInput = {
  subject: string;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  date: number;
  account: string;
  messageId: string;
  text: string;
  attachments: { name: string; size: number }[];
  archivedAt: number;
};

function isoDate(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The note an archived message becomes: its provenance first (who, when, which account, the
 * Message-ID), then the text as it came, inside a fence so nothing in it is read as Markdown.
 */
export function messageMarkdown(input: ArchiveInput): string {
  const title = input.subject.trim() || "(sin asunto)";
  const rows = [
    `| De | ${inline(formatAddress(input.from))} |`,
    `| Para | ${inline(input.to.map(formatAddress).join(", ")) || "—"} |`,
    ...(input.cc.length ? [`| CC | ${inline(input.cc.map(formatAddress).join(", "))} |`] : []),
    `| Fecha | ${isoDate(input.date)} |`,
    `| Cuenta | ${inline(input.account)} |`,
    `| Message-ID | ${inline(input.messageId) || "—"} |`,
    `| Archivado | ${isoDate(input.archivedAt)} |`,
  ];
  const longest = Math.max(
    3,
    ...[...input.text.matchAll(/`+/g)].map((match) => match[0].length + 1),
  );
  const fence = "`".repeat(longest);
  const attachments = input.attachments.length
    ? `\n\n## Adjuntos\n\n${input.attachments.map((item) => `- ${inline(item.name)} (${size(item.size)})`).join("\n")}`
    : "";
  return `# ${inline(title)}\n\n| Campo | Valor |\n| --- | --- |\n${rows.join("\n")}\n\n## Mensaje\n\n${fence}text\n${input.text.trim()}\n${fence}${attachments}\n`;
}

/** Plain text archive: the same provenance as a header block. */
/** The header of an archived message, label and value, in the order every format shows it. */
export function messageHeader(input: ArchiveInput): [string, string][] {
  return [
    ["Asunto", input.subject.trim() || "(sin asunto)"],
    ["De", formatAddress(input.from)],
    ["Para", input.to.map(formatAddress).join(", ")],
    ...(input.cc.length
      ? ([["CC", input.cc.map(formatAddress).join(", ")]] as [string, string][])
      : []),
    ["Fecha", isoDate(input.date)],
    ["Cuenta", input.account],
    ["Message-ID", input.messageId],
    ["Archivado", isoDate(input.archivedAt)],
    ...(input.attachments.length
      ? ([
          [
            "Adjuntos",
            input.attachments.map((item) => `${item.name} (${size(item.size)})`).join(", "),
          ],
        ] as [string, string][])
      : []),
  ];
}

export function messagePlainText(input: ArchiveInput): string {
  const head = [
    `Asunto: ${input.subject.trim() || "(sin asunto)"}`,
    `De: ${formatAddress(input.from)}`,
    `Para: ${input.to.map(formatAddress).join(", ")}`,
    ...(input.cc.length ? [`CC: ${input.cc.map(formatAddress).join(", ")}`] : []),
    `Fecha: ${isoDate(input.date)}`,
    `Cuenta: ${input.account}`,
    `Message-ID: ${input.messageId}`,
    `Archivado: ${isoDate(input.archivedAt)}`,
    ...(input.attachments.length
      ? [`Adjuntos: ${input.attachments.map((item) => item.name).join(", ")}`]
      : []),
  ];
  return `${head.join("\n")}\n\n${input.text.trim()}\n`;
}

/** Keyset cursor of the message list: received_at and id of the last row shown. */
export function encodeCursor(receivedAt: number, id: string): string {
  return Buffer.from(JSON.stringify([receivedAt, id])).toString("base64url");
}

export function decodeCursor(cursor: string | null | undefined): { at: number; id: string } | null {
  if (!cursor) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      Array.isArray(value) &&
      typeof value[0] === "number" &&
      Number.isFinite(value[0]) &&
      typeof value[1] === "string" &&
      value[1].length <= 80
    )
      return { at: value[0], id: value[1] };
  } catch {
    /* a malformed cursor starts from the top */
  }
  return null;
}

/**
 * Why a folder name typed by a person cannot be used, or null when it can. One level only: the
 * server's hierarchy separator (and "/", which every provider reads as one) would make nested
 * folders by accident, so a parent is chosen apart.
 */
export function folderNameError(name: string, delimiter = "/"): string | null {
  const value = name.trim();
  if (!value) return "Escribe un nombre para la carpeta.";
  if (value.length > 200) return "El nombre es demasiado largo.";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f*%]/.test(value)) return "El nombre tiene caracteres no permitidos.";
  if (value.includes("/") || (delimiter && value.includes(delimiter)))
    return `El nombre no puede llevar «${value.includes("/") ? "/" : delimiter}».`;
  if (value.toUpperCase() === "INBOX") return "Ese nombre lo usa la bandeja de entrada.";
  return null;
}

/**
 * A folder's path after its ancestor `from` was renamed to `to`: the folder itself, or one of its
 * children (IMAP renames a folder's subfolders with it). Null when it is neither.
 */
export function renamedPath(
  path: string,
  from: string,
  to: string,
  delimiter: string,
): string | null {
  if (path === from) return to;
  if (delimiter && path.startsWith(`${from}${delimiter}`)) return `${to}${path.slice(from.length)}`;
  return null;
}

/**
 * Flag changes by CONDSTORE in one folder pass: whether to read the changes since the stored
 * MODSEQ (scan), and which MODSEQ to store afterwards (save, null to keep the stored one). The
 * stored MODSEQ never passes changes nobody read: a slice whose time went on the initial window
 * keeps the old one, so the next slice still sees them.
 */
export function modseqStep(input: {
  condstore: boolean;
  stored: string | null;
  server: string | null;
  timeLeft: boolean;
}): { scan: boolean; save: string | null } {
  if (!input.server) return { scan: false, save: null };
  // Nothing to compare with yet (or no CONDSTORE): what is stored now is current.
  if (!input.condstore || !input.stored) return { scan: false, save: input.server };
  if (input.server === input.stored) return { scan: false, save: null };
  return input.timeLeft ? { scan: true, save: input.server } : { scan: false, save: null };
}

/**
 * What a folder sync must do given what was confirmed before and what the server says now. A
 * changed UIDVALIDITY makes every stored UID meaningless: the folder is fetched again (messages
 * whose location disappears are hidden, never archived documents).
 */
export function folderPlan(input: {
  storedValidity: number | null;
  serverValidity: number;
  lastUid: number;
  backfillDone: boolean;
}): { reset: boolean; fromUid: number; backfill: boolean } {
  if (input.storedValidity !== null && input.storedValidity !== input.serverValidity)
    return { reset: true, fromUid: 1, backfill: true };
  return {
    reset: false,
    fromUid: input.lastUid + 1,
    backfill: !input.backfillDone,
  };
}

/** UIDs stored locally that the server no longer has. */
export function vanished(local: readonly number[], remote: readonly number[]): number[] {
  const present = new Set(remote);
  return local.filter((uid) => !present.has(uid));
}

/** The Message-IDs in a header (References, In-Reply-To), lowercased, in order. */
export function messageIds(header: string | null | undefined): string[] {
  return [...(header ?? "").matchAll(/<[^<>\s]+>/g)].map((match) => match[0].toLowerCase());
}

/**
 * The conversation a message belongs to, as mail clients thread: the first message of its
 * References (the one that started it), else what it answers (In-Reply-To), else itself. Every
 * message of a conversation gets the same key, whatever order they arrive in.
 */
export function threadKey(input: {
  references?: string | null;
  inReplyTo?: string | null;
  messageId?: string | null;
}): string {
  return (
    messageIds(input.references)[0] ??
    messageIds(input.inReplyTo)[0] ??
    messageIds(input.messageId)[0] ??
    ""
  );
}

/** A header's value from raw header lines (folded lines joined). */
export function headerValue(raw: string, name: string): string {
  const unfolded = raw.replace(/\r?\n[ \t]+/g, " ");
  const line = unfolded
    .split(/\r?\n/)
    .find((item) => item.toLowerCase().startsWith(`${name.toLowerCase()}:`));
  return line ? line.slice(name.length + 1).trim() : "";
}

/**
 * Who a reply adds to the conversation and who it leaves out, against the message before it:
 * added are its recipients who took no part in the previous one; removed are the previous
 * one's recipients it neither writes from nor to.
 */
export function recipientChanges(
  previous: { from: MailAddress; to: MailAddress[]; cc: MailAddress[] },
  current: { from: MailAddress; to: MailAddress[]; cc: MailAddress[] },
): { added: MailAddress[]; removed: MailAddress[] } {
  const key = (item: MailAddress) => item.address.trim().toLowerCase();
  const unique = (list: MailAddress[]) =>
    list.filter(
      (item, index) => key(item) && list.findIndex((other) => key(other) === key(item)) === index,
    );
  const before = new Set([previous.from, ...previous.to, ...previous.cc].map(key));
  const now = new Set([current.from, ...current.to, ...current.cc].map(key));
  return {
    added: unique([...current.to, ...current.cc].filter((item) => !before.has(key(item)))),
    removed: unique([...previous.to, ...previous.cc].filter((item) => !now.has(key(item)))),
  };
}

/** Split a list into batches. */
export function batches<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size)
    out.push(items.slice(index, index + size));
  return out;
}
