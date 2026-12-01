import { ChevronRight, MessagesSquare, Send } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ThreadItem } from "@/app/mail/thread";
import { intl, t } from "@/app/i18n";
import { mailFrameDocument, sanitizeMailHtml } from "@/app/mail/sanitize";
import { mailMessage } from "@/server/mailbox.functions";

/**
 * The rest of a message's conversation, under it: the earlier messages, newest first, folded to
 * who, when and a line of text; each unfolds in place to its full body (cleaned and sandboxed
 * like the message itself). One row per message, however many replies went back and forth.
 */

type Item = ThreadItem;

function when(ms: number): string {
  return new Date(ms).toLocaleString(intl(), { dateStyle: "medium", timeStyle: "short" });
}

export function ThreadHistory({ currentId, items }: { currentId: string; items: Item[] }) {
  const earlier = items.filter((item) => item.id !== currentId).reverse();
  if (!earlier.length) return null;
  return (
    <section data-ui="mail-thread" className="border-t border-line">
      <h3 className="flex items-center gap-2 px-4 pt-4 pb-2 text-xs font-medium tracking-widest text-faint uppercase">
        <MessagesSquare className="size-3.5" />
        {t("Conversación")}
        <span className="tracking-normal tabular-nums">{items.length}</span>
      </h3>
      <ol className="flex flex-col gap-2 px-3 pb-4">
        {earlier.map((item) => (
          <ThreadCard key={item.id} item={item} />
        ))}
      </ol>
    </section>
  );
}

function ThreadCard({ item }: { item: Item }) {
  const [open, setOpen] = useState(false);
  return (
    <li
      data-thread-message={item.id}
      className="overflow-hidden rounded-lg border border-line bg-surface"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-elevated"
      >
        <ChevronRight
          className={`mt-0.5 size-4 shrink-0 text-faint transition-transform ${open ? "rotate-90" : ""}`}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-2 text-sm">
            {item.role === "sent" ? <Send className="size-3.5 shrink-0 text-faint" /> : null}
            <span className={`min-w-0 flex-1 truncate ${item.seen ? "" : "font-semibold"}`}>
              {item.from.name || item.from.address}
            </span>
            <time className="shrink-0 text-xs text-faint tabular-nums">{when(item.sentAt)}</time>
          </span>
          {open ? (
            <span className="truncate text-xs text-faint">
              {t("Para")}: {item.to.map((person) => person.name || person.address).join(", ")}
            </span>
          ) : (
            <span className="truncate text-xs text-muted">{item.snippet}</span>
          )}
        </span>
      </button>
      {open ? <ThreadBody id={item.id} /> : null}
    </li>
  );
}

/** A conversation message's body: its HTML in the same locked frame, or its text. */
function ThreadBody({ id }: { id: string }) {
  const [message, setMessage] = useState<{ html: string; text: string } | null>(null);
  const [height, setHeight] = useState(200);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    let alive = true;
    void mailMessage({ data: { id } })
      .then((answer) => alive && answer.ok && setMessage(answer.message))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id]);
  const doc = useMemo(() => {
    if (!message?.html) return null;
    const clean = sanitizeMailHtml(message.html, { remote: false, cid: new Map() });
    return mailFrameDocument(clean.html, { remote: false, origin: window.location.origin });
  }, [message]);
  if (!message) return <p className="px-4 pb-3 text-sm text-faint">{t("Cargando…")}</p>;
  if (!doc)
    return (
      <pre className="border-t border-line p-4 font-sans text-sm whitespace-pre-wrap break-words">
        {message.text || t("(sin contenido)")}
      </pre>
    );
  return (
    <iframe
      title={t("Contenido del mensaje")}
      // Same origin to measure its height; never allow-scripts.
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={doc}
      ref={frame}
      onLoad={() => {
        const root = frame.current?.contentDocument?.documentElement;
        if (!root) return;
        const measure = () => setHeight(Math.max(80, Math.ceil(root.scrollHeight) + 2));
        measure();
        new ResizeObserver(measure).observe(root);
      }}
      style={{ height }}
      className="block w-full border-0 border-t border-line bg-white"
    />
  );
}
