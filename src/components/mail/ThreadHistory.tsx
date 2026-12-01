import { ChevronRight, MessagesSquare, Send, UserMinus, UserPlus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ThreadItem } from "@/app/mail/thread";
import { intl, t } from "@/app/i18n";
import { recipientChanges } from "@/domain/mail/message";
import { mailFrameDocument, sanitizeMailHtml } from "@/app/mail/sanitize";
import { mailMessage } from "@/server/mailbox.functions";

/**
 * The rest of a message's conversation, under it: the earlier messages, newest first, each with
 * who wrote it, to whom (To and CC) and who joined or left with it, folded to a line of text; each unfolds in place to its full body (cleaned and sandboxed
 * like the message itself). One row per message, however many replies went back and forth.
 */

type Item = ThreadItem;

function when(ms: number): string {
  return new Date(ms).toLocaleString(intl(), { dateStyle: "medium", timeStyle: "short" });
}

type Person = { name: string; address: string };
type Changes = { added: Person[]; removed: Person[] };

/** A person by name, or with the address too when the card is open. */
function who(person: Person, full: boolean): string {
  if (!person.name || person.name === person.address) return person.address;
  return full ? `${person.name} <${person.address}>` : person.name;
}

export function ThreadHistory({ currentId, items }: { currentId: string; items: Item[] }) {
  // Who each message added or left out, against the one before it (oldest first).
  const changes = new Map<string, Changes>();
  items.forEach((item, index) => {
    const previous = items[index - 1];
    if (previous) changes.set(item.id, recipientChanges(previous, item));
  });
  const earlier = items.filter((item) => item.id !== currentId).reverse();
  if (!earlier.length) return null;
  const latest = changes.get(currentId);
  return (
    <section data-ui="mail-thread" className="border-t border-line">
      <h3 className="flex items-center gap-2 px-4 pt-4 pb-2 text-xs font-medium tracking-widest text-faint uppercase">
        <MessagesSquare className="size-3.5" />
        {t("Conversación")}
        <span className="tracking-normal tabular-nums">{items.length}</span>
      </h3>
      {latest && (latest.added.length || latest.removed.length) ? (
        <div data-ui="mail-thread-latest" className="px-4 pb-2 text-xs">
          <PeopleChanges changes={latest} full={false} />
        </div>
      ) : null}
      <ol className="flex flex-col gap-2 px-3 pb-4">
        {earlier.map((item) => (
          <ThreadCard key={item.id} item={item} changes={changes.get(item.id)} />
        ))}
      </ol>
    </section>
  );
}

/** Who joined the conversation with a message and who no longer receives it. */
function PeopleChanges({ changes, full }: { changes: Changes; full: boolean }) {
  return (
    <span className="flex flex-col gap-0.5">
      {changes.added.length ? (
        <span data-ui="thread-added" className="flex min-w-0 items-center gap-1 text-accent">
          <UserPlus className="size-3.5 shrink-0" />
          <span className="truncate">
            {t("Se sumó")}: {changes.added.map((person) => who(person, full)).join(", ")}
          </span>
        </span>
      ) : null}
      {changes.removed.length ? (
        <span data-ui="thread-removed" className="flex min-w-0 items-center gap-1 text-faint">
          <UserMinus className="size-3.5 shrink-0" />
          <span className="truncate">
            {t("Ya no está")}:{" "}
            <span className="line-through">
              {changes.removed.map((person) => who(person, full)).join(", ")}
            </span>
          </span>
        </span>
      ) : null}
    </span>
  );
}

function ThreadCard({ item, changes }: { item: Item; changes?: Changes }) {
  const [open, setOpen] = useState(false);
  const line = (label: string, people: Person[], ui: string) =>
    people.length ? (
      <span data-ui={ui} className={`text-xs text-muted ${open ? "break-words" : "truncate"}`}>
        <span className="text-faint">{label}:</span>{" "}
        {people.map((person) => who(person, open)).join(", ")}
      </span>
    ) : null;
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
            <span
              data-ui="thread-from"
              className={`min-w-0 flex-1 truncate ${item.seen ? "" : "font-semibold"}`}
            >
              {who(item.from, open)}
            </span>
            <time className="shrink-0 text-xs text-faint tabular-nums">{when(item.sentAt)}</time>
          </span>
          {line(t("Para"), item.to, "thread-to")}
          {line("CC", item.cc, "thread-cc")}
          {changes && (changes.added.length || changes.removed.length) ? (
            <span className="text-xs">
              <PeopleChanges changes={changes} full={open} />
            </span>
          ) : null}
          {open ? null : <span className="truncate text-xs text-muted">{item.snippet}</span>}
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
