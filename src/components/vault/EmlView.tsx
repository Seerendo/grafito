import { ChevronRight, Download, Mail, Paperclip } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { intl, t } from "@/app/i18n";
import { printElement, usePrinter } from "@/app/print";
import { mailFrameDocument, sanitizeMailHtml } from "@/app/mail/sanitize";

/**
 * A saved email (.eml) as a mail client shows it: who, to whom, when, the body (cleaned and
 * sandboxed like the mail screen does), its attachments, every header of its journey (Received,
 * DKIM, Message-ID…) and the messages attached to it, each unfolding the same way: a whole
 * conversation saved as one .eml reads message by message.
 */

type Address = { name?: string; address?: string; group?: Address[] };
type Parsed = {
  headers: { key: string; originalKey?: string; value: string }[];
  from?: Address;
  to?: Address[];
  cc?: Address[];
  subject?: string;
  date?: string;
  messageId?: string;
  html?: string;
  text?: string;
  attachments: {
    filename: string | null;
    mimeType: string;
    contentId?: string;
    content: ArrayBuffer | string;
    disposition?: string | null;
  }[];
};

const MAX_DEPTH = 6;

async function parse(source: ArrayBuffer): Promise<Parsed> {
  const { default: PostalMime } = await import("postal-mime");
  return (await PostalMime.parse(source, {
    attachmentEncoding: "arraybuffer",
    forceRfc822Attachments: true,
  })) as unknown as Parsed;
}

function person(item: Address | undefined): string {
  if (!item) return "";
  if (item.group) return item.group.map(person).join(", ");
  if (item.name && item.address) return `${item.name} <${item.address}>`;
  return item.address || item.name || "";
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const byteLength = (content: ArrayBuffer | string) =>
  typeof content === "string" ? content.length : content.byteLength;

const isMessage = (item: Parsed["attachments"][number]) =>
  item.mimeType === "message/rfc822" || /\.eml$/i.test(item.filename ?? "");

export function EmlView({
  url,
  title,
  printAs = null,
}: {
  url: string;
  title: string;
  /** The document it prints as; without one it does not print. */
  printAs?: string | null;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState<Parsed | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(String(response.status));
        const parsed = await parse(await response.arrayBuffer());
        if (alive) setMessage(parsed);
      } catch {
        if (alive) setError(t("No se pudo leer el correo."));
      }
    })();
    return () => {
      alive = false;
    };
  }, [url]);
  usePrinter(printAs ?? "", printAs && message ? () => printElement(root.current!, title) : null);
  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!message) return <p className="text-sm text-faint">{t("Cargando…")}</p>;
  return (
    <div ref={root} data-ui="eml-view" aria-label={title} className="mx-auto w-full max-w-4xl">
      <MessageBlock message={message} depth={0} />
    </div>
  );
}

function MessageBlock({ message, depth }: { message: Parsed; depth: number }) {
  const files = message.attachments.filter(
    // Every part: attachments and the images embedded in the body too (all are in the .eml).
    (item) => !isMessage(item),
  );
  const nested = message.attachments.filter(isMessage);
  const when = message.date ? new Date(message.date) : null;
  const rows: [string, string][] = [
    [t("De"), person(message.from)],
    [t("Para"), (message.to ?? []).map(person).join(", ")],
    ...(message.cc?.length
      ? ([["CC", message.cc.map(person).join(", ")]] as [string, string][])
      : []),
    [
      t("Fecha"),
      when && !Number.isNaN(when.getTime())
        ? when.toLocaleString(intl(), { dateStyle: "full", timeStyle: "long" })
        : (message.date ?? ""),
    ],
  ];
  return (
    <article
      data-ui="eml-message"
      className="overflow-hidden rounded-lg border border-line bg-surface"
    >
      <header className="space-y-2 border-b border-line p-4">
        <h2 className="flex items-start gap-2 text-lg font-semibold">
          <Mail className="mt-1 size-4 shrink-0 text-faint" />
          <span className="min-w-0 break-words">{message.subject || t("(sin asunto)")}</span>
        </h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          {rows.map(([label, value]) =>
            value ? (
              <div key={label} className="contents">
                <dt className="text-faint">{label}</dt>
                <dd className="min-w-0 break-words">{value}</dd>
              </div>
            ) : null,
          )}
        </dl>
        <Headers headers={message.headers} />
      </header>
      <Body message={message} />
      {files.length ? (
        <ul data-ui="eml-attachments" className="flex flex-col gap-1 border-t border-line p-3">
          {files.map((item, index) => (
            <Attachment key={index} item={item} />
          ))}
        </ul>
      ) : null}
      {nested.length && depth < MAX_DEPTH ? (
        <section data-ui="eml-nested" className="space-y-2 border-t border-line p-3">
          {nested.map((item, index) => (
            <NestedMessage key={index} item={item} depth={depth + 1} />
          ))}
        </section>
      ) : null}
    </article>
  );
}

/** Every header as it arrived: the message's whole journey, for whoever has to check it. */
function Headers({ headers }: { headers: Parsed["headers"] }) {
  return (
    <details data-ui="eml-headers" className="text-xs">
      <summary className="cursor-pointer text-muted select-none">
        {t("Cabeceras completas ({0})", { 0: headers.length })}
      </summary>
      <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-inset p-3 font-mono leading-relaxed whitespace-pre-wrap break-all">
        {headers.map((header) => `${header.originalKey || header.key}: ${header.value}`).join("\n")}
      </pre>
    </details>
  );
}

/** The message's embedded images by Content-ID, as data: URLs its frame may show. */
function embedded(message: Parsed): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of message.attachments) {
    if (!item.contentId || !item.mimeType.startsWith("image/")) continue;
    const bytes =
      typeof item.content === "string"
        ? new TextEncoder().encode(item.content)
        : new Uint8Array(item.content);
    let binary = "";
    for (let at = 0; at < bytes.length; at += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    map.set(item.contentId.replace(/^<|>$/g, ""), `data:${item.mimeType};base64,${btoa(binary)}`);
  }
  return map;
}

function Body({ message }: { message: Parsed }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(240);
  const doc = useMemo(() => {
    if (!message.html) return null;
    // Images embedded in the message (cid:) shown from its own parts, as data: URLs.
    const clean = sanitizeMailHtml(message.html, { remote: false, cid: embedded(message) });
    return mailFrameDocument(clean.html, { remote: false, origin: window.location.origin });
  }, [message]);
  if (!doc)
    return (
      <pre data-ui="eml-text" className="p-4 font-sans text-sm whitespace-pre-wrap break-words">
        {message.text || t("(sin contenido)")}
      </pre>
    );
  return (
    <iframe
      title={t("Contenido del mensaje")}
      // Same origin to measure its height; never allow-scripts, so nothing in it runs.
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={doc}
      ref={frame}
      onLoad={() => {
        const root = frame.current?.contentDocument?.documentElement;
        if (!root) return;
        const measure = () => setHeight(Math.max(120, Math.ceil(root.scrollHeight) + 2));
        measure();
        new ResizeObserver(measure).observe(root);
      }}
      style={{ height }}
      className="block w-full border-0 bg-white"
    />
  );
}

function Attachment({ item }: { item: Parsed["attachments"][number] }) {
  const name = item.filename || t("(sin nombre)");
  const download = () => {
    const blob = new Blob([item.content], { type: item.mimeType || "application/octet-stream" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  };
  return (
    <li className="flex items-center gap-2 text-sm">
      <Paperclip className="size-4 shrink-0 text-faint" />
      <span className="min-w-0 flex-1 truncate">
        {name} <span className="text-xs text-faint">{size(byteLength(item.content))}</span>
      </span>
      <button
        type="button"
        aria-label={t("Descargar {0}", { 0: name })}
        onClick={download}
        className="grid size-8 place-items-center rounded-md border border-line hover:bg-elevated"
      >
        <Download className="size-4" />
      </button>
    </li>
  );
}

/** A message attached to this one (a conversation's earlier messages), folded until asked. */
function NestedMessage({ item, depth }: { item: Parsed["attachments"][number]; depth: number }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<Parsed | null>(null);
  useEffect(() => {
    if (!open || message) return;
    const source =
      typeof item.content === "string"
        ? new TextEncoder().encode(item.content).buffer
        : item.content;
    void parse(source as ArrayBuffer)
      .then(setMessage)
      .catch(() => undefined);
  }, [open, message, item]);
  return (
    <div data-ui="eml-attached" className="rounded-lg border border-line">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-elevated"
      >
        <ChevronRight
          className={`size-4 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
        />
        <Mail className="size-4 shrink-0 text-faint" />
        <span className="min-w-0 flex-1 truncate">{item.filename || t("Mensaje adjunto")}</span>
      </button>
      {open ? (
        message ? (
          <div className="p-2">
            <MessageBlock message={message} depth={depth} />
          </div>
        ) : (
          <p className="px-3 pb-2 text-sm text-faint">{t("Cargando…")}</p>
        )
      ) : null}
    </div>
  );
}
