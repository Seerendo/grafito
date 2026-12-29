import { MediaPlayer } from "@/components/ui/MediaPlayer";
import { mediaKind } from "@/domain/media";
import {
  Archive,
  Download,
  EyeOff,
  FileDown,
  ImageOff,
  Forward,
  MailOpen,
  Reply,
  CalendarPlus,
  Flag,
  ReplyAll,
  Paperclip,
  Printer,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { intl, t } from "@/app/i18n";
import { mailFrameDocument, sanitizeMailHtml } from "@/app/mail/sanitize";
import { useDesktopWindows } from "@/app/desktop-windows";
import { printPicture, printText, run, usePrint } from "@/app/print";
import { useVault } from "@/app/vault/store";
import { syncVault } from "@/app/vault/sync";
import { riskyAttachment } from "@/domain/mail/message";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/app/toast";
import type { Draft } from "./Compose";
import { InvitationCard } from "./Invitation";
import { ThreadHistory } from "./ThreadHistory";
import { useThread } from "@/app/mail/thread";
import { PdfView } from "@/components/vault/PdfView";
import {
  mailArchive,
  mailArchiveTargets,
  mailAttachment,
  mailMark,
  mailMessage,
} from "@/server/mailbox.functions";

/**
 * One message: who and when, the body (HTML cleaned and shown in a sandboxed frame, or the plain
 * text), its attachments (downloaded on demand by the worker, scanned, then shown with Grafito's
 * own viewers) and what can be done with it here: local marks and archiving into the vault.
 */

type Detail = Extract<Awaited<ReturnType<typeof mailMessage>>, { ok: true }>["message"];
type Attachment = Detail["attachments"][number];
type Link = { url: string; download: string };

/** What the preview of an attachment prints as. */
const PREVIEW = "mail-attachment";

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** People as «Name <address>, » so they show as chips with their names. */
function chipsOf(list: { name: string; address: string }[]): string {
  return list
    .map((item) =>
      item.name ? `${item.name.replace(/[<>,;"]/g, "")} <${item.address}>` : item.address,
    )
    .map((item) => `${item}, `)
    .join("");
}

function people(list: { name: string; address: string }[]): string {
  return list
    .map((item) => (item.name ? `${item.name} <${item.address}>` : item.address))
    .join(", ");
}

/** Ask the worker for an attachment and wait (at most a minute) until it is ready or refused. */
async function fetchAttachment(
  id: string,
  onStatus: (status: string) => void,
): Promise<Link | string> {
  const deadline = Date.now() + 60_000;
  let wait = 600;
  for (;;) {
    const answer = await mailAttachment({ data: { id } }).catch(() => null);
    if (!answer?.ok) return answer?.error ?? "No se pudo abrir el adjunto.";
    onStatus(answer.status);
    if (answer.status === "ready" && answer.url && answer.download)
      return { url: answer.url, download: answer.download };
    if (answer.status === "blocked") return "El antivirus bloqueó este adjunto.";
    if (answer.status === "too_large") return "El adjunto supera el tamaño permitido.";
    if (answer.status === "failed") return "No se pudo descargar el adjunto. Inténtalo otra vez.";
    if (Date.now() > deadline) return "El adjunto tarda en llegar. Inténtalo en un momento.";
    await new Promise((resolve) => setTimeout(resolve, wait));
    wait = Math.min(3000, wait * 1.5);
  }
}

/** What a right click on the list asked for, done once the message is open. */
export type Intent = "reply" | "replyAll" | "forward" | "meeting" | "archive";

export type MeetingPrefill = { title: string; attendees: string[]; description: string };

export function MessageView({
  id,
  onChanged,
  onCompose,
  onSchedule,
  intent = null,
  onIntentDone,
}: {
  id: string;
  onChanged: (change: { seen?: boolean; flagged?: boolean; hidden?: boolean }) => void;
  onCompose: (draft: Draft) => void;
  onSchedule: (prefill: MeetingPrefill) => void;
  intent?: Intent | null;
  onIntentDone?: () => void;
}) {
  const perform = useRef<((intent: Intent) => void) | null>(null);
  const [message, setMessage] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [remote, setRemote] = useState(false);
  const [cid, setCid] = useState<Map<string, string>>(new Map());
  const [states, setStates] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{ attachment: Attachment; link: Link } | null>(null);
  const [archiving, setArchiving] = useState<{ attachments: string[] } | null>(null);
  // The conversation this message belongs to (itself alone when it has none).
  const thread = useThread(id);
  const [askHistory, setAskHistory] = useState(false);

  useEffect(() => {
    let alive = true;
    void mailMessage({ data: { id } })
      .then((answer) => {
        if (!alive) return;
        if (answer.ok) setMessage(answer.message);
        else setError(answer.error);
      })
      .catch(() => alive && setError("No se pudo abrir el mensaje."));
    return () => {
      alive = false;
    };
  }, [id]);

  // Embedded images (cid:) are fetched like attachments, then shown through signed links.
  useEffect(() => {
    if (!message?.html || !/cid:/i.test(message.html)) return;
    let alive = true;
    const inline = message.attachments.filter(
      (item) => item.contentId && item.contentType.startsWith("image/"),
    );
    void Promise.all(
      inline.slice(0, 20).map(async (item) => {
        const link = await fetchAttachment(item.id, () => undefined);
        return typeof link === "string"
          ? null
          : ([item.contentId, `${window.location.origin}${link.url}`] as const);
      }),
    ).then((pairs) => {
      if (alive)
        setCid(new Map(pairs.filter((pair): pair is readonly [string, string] => Boolean(pair))));
    });
    return () => {
      alive = false;
    };
  }, [message]);

  const body = useMemo(() => {
    if (!message?.html) return null;
    const clean = sanitizeMailHtml(message.html, { remote, cid });
    return {
      doc: mailFrameDocument(clean.html, {
        remote,
        origin: typeof window === "undefined" ? "" : window.location.origin,
      }),
      blocked: clean.blockedRemote,
    };
  }, [message, remote, cid]);

  const scroller = useRef<HTMLElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [frameHeight, setFrameHeight] = useState(400);

  // The compact bar shows once the message has scrolled past its full header (by position, so a
  // tab that is not shown never counts as scrolled).
  const onScroll = () => {
    const root = scroller.current;
    const header = headerRef.current;
    if (!root || !header) return;
    setCollapsed(root.scrollTop > Math.max(40, header.offsetHeight - 48));
  };

  // The body grows to its content, so the whole message scrolls as one.
  const fitFrame = () => {
    const doc = frame.current?.contentDocument;
    if (!doc?.documentElement) return;
    const measure = () =>
      setFrameHeight(Math.max(120, Math.ceil(doc.documentElement.scrollHeight) + 2));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(doc.documentElement);
    for (const image of doc.images) image.addEventListener("load", measure, { once: true });
    frame.current?.addEventListener("load", () => observer.disconnect(), { once: true });
  };

  useEffect(() => {
    if (!message || !intent) return;
    perform.current?.(intent);
    onIntentDone?.();
    // Only when a new intent arrives for a loaded message.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message, intent]);

  if (error) return <p className="p-6 text-sm text-danger">{t(error)}</p>;
  if (!message) return <p className="p-6 text-sm text-faint">{t("Cargando…")}</p>;

  const mark = async (change: { seen?: boolean; flagged?: boolean; hidden?: boolean }) => {
    const answer = await mailMark({ data: { id, ...change } }).catch(() => null);
    if (!answer?.ok) return;
    setMessage({ ...message, ...change });
    onChanged(change);
  };

  const open = async (attachment: Attachment, download: boolean) => {
    const link = await fetchAttachment(attachment.id, (status) =>
      setStates((current) => ({ ...current, [attachment.id]: status })),
    );
    if (typeof link === "string") {
      setStates((current) => ({ ...current, [attachment.id]: link }));
      return;
    }
    setStates((current) => ({ ...current, [attachment.id]: "ready" }));
    if (download || riskyAttachment(attachment.filename)) window.location.assign(link.download);
    else setPreview({ attachment, link });
  };

  const files = message.attachments.filter((item) => !item.inline || !item.contentId);

  // Replies and forwards carry the original below the text, as Outlook and Zimbra do.
  const prefixed = (prefix: string) =>
    new RegExp(`^${prefix}:`, "i").test(message.subject)
      ? message.subject
      : `${prefix}: ${message.subject}`;
  const reply = (all: boolean) => {
    const own = message.account.email.toLowerCase();
    const first = message.replyTo.length ? message.replyTo : [message.from];
    const others = all
      ? [...message.to, ...message.cc].filter(
          (item) =>
            item.address.toLowerCase() !== own &&
            !first.some((entry) => entry.address.toLowerCase() === item.address.toLowerCase()),
        )
      : [];
    onCompose({
      accountId: message.account.id,
      to: chipsOf(first),
      cc: chipsOf(others),
      subject: prefixed("Re"),
      text: "",
      replyTo: message.id,
      quote: { messageId: message.id, kind: "reply" },
    });
  };
  // A meeting about this message: its subject without Re:/Rv:, its people, its text.
  const meeting = () => {
    const own = message.account.email.toLowerCase();
    const people = [message.from, ...message.to, ...message.cc]
      .map((item) => item.address.toLowerCase())
      .filter((item, index, all) => item && item !== own && all.indexOf(item) === index);
    onSchedule({
      title: message.subject.replace(/^((re|rv|fw|fwd)\s*:\s*)+/i, "").trim(),
      attendees: people,
      description: message.text.slice(0, 4000),
    });
  };
  const forwardWith = (history: boolean) => {
    setAskHistory(false);
    onCompose({
      accountId: message.account.id,
      to: "",
      cc: "",
      subject: prefixed("Rv"),
      text: "",
      quote: { messageId: message.id, kind: "forward", history },
      replyTo: null,
    });
  };
  // A message with earlier ones in its conversation asks whether they go too.
  const forward = () => {
    if (thread.length > 1) setAskHistory(true);
    else forwardWith(false);
  };

  perform.current = (wanted) => {
    if (wanted === "reply") reply(false);
    else if (wanted === "replyAll") reply(true);
    else if (wanted === "forward") forward();
    else if (wanted === "meeting") meeting();
    else setArchiving({ attachments: [] });
  };

  return (
    <article
      ref={scroller}
      onScroll={onScroll}
      data-ui="mail-message"
      className="relative flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      {/* Like a collapsing app bar: once the full header scrolls away, a compact one stays. */}
      <div className="sticky top-0 z-10 h-0">
        <div
          data-ui="mail-compact-bar"
          aria-hidden={!collapsed}
          className={`absolute inset-x-0 top-0 flex items-center gap-1 border-b border-line bg-surface/95 px-3 py-1.5 backdrop-blur transition duration-200 ${collapsed ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-full opacity-0"}`}
        >
          <p className="min-w-0 flex-1 truncate text-sm font-semibold">
            {message.subject || t("(sin asunto)")}
          </p>
          {(
            [
              ["Responder", <Reply key="r" className="size-4" />, () => reply(false)],
              ["Responder a todos", <ReplyAll key="a" className="size-4" />, () => reply(true)],
              ["Reenviar", <Forward key="f" className="size-4" />, forward],
              ["Programar reunión", <CalendarPlus key="m" className="size-4" />, meeting],
              [
                message.flagged ? "Quitar ficha" : "Fichar",
                <Flag
                  key="g"
                  className={`size-4 ${message.flagged ? "fill-current text-danger" : ""}`}
                />,
                () => void mark({ flagged: !message.flagged }),
              ],
              [
                "Archivar en Grafito",
                <Archive key="v" className="size-4" />,
                () => setArchiving({ attachments: [] }),
              ],
            ] as const
          ).map(([label, icon, run]) => (
            <button
              key={label}
              type="button"
              tabIndex={collapsed ? 0 : -1}
              aria-label={t(label)}
              title={t(label)}
              onClick={run}
              className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
            >
              {icon}
            </button>
          ))}
        </div>
      </div>
      <header ref={headerRef} className="flex flex-col gap-1 border-b border-line p-4">
        <h2 className="text-lg font-semibold break-words">
          {message.subject || t("(sin asunto)")}
        </h2>
        <p className="text-sm">
          <span className="text-faint">{t("De")}: </span>
          {people([message.from])}
        </p>
        {message.to.length ? (
          <p className="text-sm text-muted">
            <span className="text-faint">{t("Para")}: </span>
            {people(message.to)}
          </p>
        ) : null}
        {message.cc.length ? (
          <p className="text-sm text-muted">
            <span className="text-faint">{t("CC")}: </span>
            {people(message.cc)}
          </p>
        ) : null}
        <p className="text-xs text-faint">
          {new Date(message.sentAt ?? message.receivedAt).toLocaleString(intl(), {
            dateStyle: "full",
            timeStyle: "short",
          })}{" "}
          · {message.account.email}
          {message.folders.length
            ? ` · ${message.folders.map((item) => item.name).join(", ")}`
            : ""}
        </p>
        <div className="mt-2 flex flex-wrap gap-2 text-sm">
          <button
            type="button"
            onClick={() => reply(false)}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-2.5 hover:bg-elevated"
          >
            <Reply className="size-4" />
            {t("Responder")}
          </button>
          <button
            type="button"
            onClick={() => reply(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-2.5 hover:bg-elevated"
          >
            <ReplyAll className="size-4" />
            {t("Responder a todos")}
          </button>
          <button
            type="button"
            onClick={forward}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-2.5 hover:bg-elevated"
          >
            <Forward className="size-4" />
            {t("Reenviar")}
          </button>
          <button
            type="button"
            onClick={meeting}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-2.5 hover:bg-elevated"
          >
            <CalendarPlus className="size-4" />
            {t("Programar reunión")}
          </button>
          <button
            type="button"
            onClick={() => void mark({ flagged: !message.flagged })}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-2.5 hover:bg-elevated"
            aria-pressed={message.flagged}
          >
            <Flag className={`size-4 ${message.flagged ? "fill-current text-danger" : ""}`} />
            {message.flagged ? t("Quitar ficha") : t("Fichar")}
          </button>
          <button
            type="button"
            onClick={() => void mark({ seen: false })}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-2.5 hover:bg-elevated"
          >
            <MailOpen className="size-4" />
            {t("Marcar como no leído")}
          </button>
          <button
            type="button"
            onClick={() => void mark({ hidden: true })}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-2.5 hover:bg-elevated"
          >
            <EyeOff className="size-4" />
            {t("Ocultar aquí")}
          </button>
          <button
            type="button"
            onClick={() => setArchiving({ attachments: [] })}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-accent px-2.5 font-medium text-accent-fg"
          >
            <Archive className="size-4" />
            {t("Archivar en Grafito")}
          </button>
        </div>
        {message.archived.length ? (
          <p className="text-xs text-muted">
            {t("Archivado en Grafito: {0}", { 0: message.archived.length })}
          </p>
        ) : null}
      </header>
      {message.attachments.some(
        (item) => /calendar/i.test(item.contentType) || /\.ics$/i.test(item.filename),
      ) ? (
        <InvitationCard messageId={message.id} own={message.account.email} />
      ) : null}
      {files.length ? (
        <ul data-ui="mail-attachments" className="flex flex-col gap-1 border-b border-line p-3">
          {files.map((attachment) => {
            const state = states[attachment.id] ?? attachment.status;
            const risky = riskyAttachment(attachment.filename);
            return (
              <li
                key={attachment.id}
                data-attachment={attachment.id}
                className="flex flex-wrap items-center gap-2 text-sm"
              >
                <Paperclip className="size-4 shrink-0 text-faint" />
                <span className="min-w-0 flex-1 truncate" title={attachment.filename}>
                  {attachment.filename || t("(sin nombre)")}{" "}
                  <span className="text-xs text-faint">{size(attachment.size)}</span>
                  {risky ? (
                    <span className="ml-2 text-xs text-danger">
                      {t("Tipo de archivo peligroso")}
                    </span>
                  ) : null}
                </span>
                <span data-ui="attachment-state" className="text-xs text-faint">
                  {state === "queued" || state === "downloading"
                    ? t("Descargando…")
                    : state === "blocked"
                      ? t("Bloqueado por el antivirus")
                      : state === "ready" || state === "none"
                        ? ""
                        : t(state)}
                </span>
                {!risky ? (
                  <button
                    type="button"
                    onClick={() => void open(attachment, false)}
                    className="h-8 rounded-md border border-line px-2 hover:bg-elevated"
                  >
                    {t("Ver")}
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-label={t("Descargar")}
                  onClick={() => void open(attachment, true)}
                  className="grid size-8 place-items-center rounded-md border border-line hover:bg-elevated"
                >
                  <Download className="size-4" />
                </button>
                <button
                  type="button"
                  aria-label={t("Guardar en Grafito")}
                  onClick={async () => {
                    const link = await fetchAttachment(attachment.id, (status) =>
                      setStates((current) => ({ ...current, [attachment.id]: status })),
                    );
                    if (typeof link === "string")
                      setStates((current) => ({ ...current, [attachment.id]: link }));
                    else setArchiving({ attachments: [attachment.id] });
                  }}
                  className="grid size-8 place-items-center rounded-md border border-line hover:bg-elevated"
                >
                  <FileDown className="size-4" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {body?.blocked ? (
        <button
          type="button"
          onClick={() => setRemote(true)}
          className="flex items-center gap-2 border-b border-line px-4 py-2 text-left text-xs text-muted hover:bg-elevated"
        >
          <ImageOff className="size-4" />
          {t("Imágenes de internet bloqueadas: {0}. Cargarlas", { 0: body.blocked })}
        </button>
      ) : null}
      <div className="shrink-0">
        {message.bodyState === "too_large" ? (
          <p className="p-4 text-sm text-muted">
            {t(
              "El cuerpo de este mensaje es demasiado grande para guardarlo. Archívalo como .eml para conservarlo completo.",
            )}
          </p>
        ) : body ? (
          <iframe
            title={t("Contenido del mensaje")}
            data-ui="mail-body"
            // Same origin so its height can be measured; never allow-scripts, so nothing in it
            // runs (its CSP forbids scripts too).
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
            srcDoc={body.doc}
            ref={frame}
            onLoad={fitFrame}
            style={{ height: frameHeight }}
            className="block w-full border-0 bg-white"
          />
        ) : (
          <pre
            data-ui="mail-text"
            className="p-4 font-sans text-sm whitespace-pre-wrap break-words"
          >
            {message.text || message.snippet || t("(sin contenido)")}
          </pre>
        )}
      </div>
      <ThreadHistory currentId={message.id} items={thread} />
      {askHistory ? (
        <Modal title={t("Reenviar")} onClose={() => setAskHistory(false)}>
          <div data-ui="mail-forward-history" className="flex flex-col gap-4 text-sm">
            <p>
              {t(
                "Este correo es parte de una conversación de {0} mensajes. ¿Reenviar también el historial?",
                {
                  0: thread.length,
                },
              )}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => forwardWith(false)}
                className="h-10 rounded-md border border-line px-4 hover:bg-elevated"
              >
                {t("Solo este mensaje")}
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => forwardWith(true)}
                className="h-10 rounded-md bg-accent px-4 font-medium text-accent-fg"
              >
                {t("Con el historial")}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
      {preview ? (
        <AttachmentPreview
          attachment={preview.attachment}
          link={preview.link}
          onClose={() => setPreview(null)}
          onSave={() => {
            setArchiving({ attachments: [preview.attachment.id] });
            setPreview(null);
          }}
        />
      ) : null}
      {archiving ? (
        <ArchiveDialog
          message={message}
          attachments={archiving.attachments}
          conversation={thread.length}
          onClose={() => setArchiving(null)}
          onDone={(text) => {
            setArchiving(null);
            toast(text);
          }}
        />
      ) : null}
    </article>
  );
}

const TEXTUAL = /^(text\/(plain|markdown|csv)|application\/json)$/i;

function AttachmentPreview({
  attachment,
  link,
  onClose,
  onSave,
}: {
  attachment: Attachment;
  link: Link;
  onClose: () => void;
  onSave: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const printPdf = usePrint(PREVIEW);
  const type = attachment.contentType.toLowerCase();
  const textual = TEXTUAL.test(type) || /\.(txt|md|csv|log)$/i.test(attachment.filename);
  useEffect(() => {
    if (!textual) return;
    void fetch(link.url)
      .then((response) => response.text())
      .then((value) => setText(value.slice(0, 200_000)))
      .catch(() => setText(""));
  }, [link.url, textual]);
  const media = mediaKind(type, attachment.filename);
  let content: React.ReactNode;
  if (type === "application/pdf" || /\.pdf$/i.test(attachment.filename))
    content = (
      <div className="h-[70vh]">
        <PdfView url={link.url} title={attachment.filename} printAs={PREVIEW} />
      </div>
    );
  else if (/^image\/(png|jpeg|gif|webp|bmp)$/.test(type))
    content = (
      <img src={link.url} alt={attachment.filename} className="mx-auto max-h-[70vh] max-w-full" />
    );
  else if (media)
    content = (
      <MediaPlayer
        kind={media}
        url={link.url}
        name={attachment.filename}
        downloadUrl={link.download}
        className={media === "video" ? "max-h-[70vh] w-full" : "w-full"}
      />
    );
  else if (textual)
    content = (
      <pre className="max-h-[70vh] overflow-auto text-sm whitespace-pre-wrap">
        {text ?? t("Cargando…")}
      </pre>
    );
  else
    content = (
      <p className="text-sm text-muted">{t("Sin vista previa para este tipo de archivo.")}</p>
    );
  const print =
    printPdf ??
    (/^image\/(png|jpeg|gif|webp|bmp)$/.test(type)
      ? () => void run(() => printPicture(link.url, attachment.filename))
      : textual && text !== null
        ? () => void run(() => printText(text, attachment.filename))
        : null);
  return (
    <Modal title={attachment.filename || t("Adjunto")} onClose={onClose} wide>
      <div className="flex flex-col gap-3">
        {content}
        <div className="flex gap-2">
          <a
            href={link.download}
            className="inline-flex h-10 items-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-elevated"
          >
            <Download className="size-4" />
            {t("Descargar")}
          </a>
          {print ? (
            <button
              type="button"
              onClick={print}
              className="inline-flex h-10 items-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-elevated"
            >
              <Printer className="size-4" />
              {t("Imprimir")}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onSave}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg"
          >
            <FileDown className="size-4" />
            {t("Guardar en Grafito")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

type Target = { key: string; label: string; shareId: string | null; portfolioId: string | null };

function ArchiveDialog({
  message,
  attachments,
  conversation,
  onClose,
  onDone,
}: {
  message: Detail;
  attachments: string[];
  /** Messages in its conversation (1 when it stands alone). */
  conversation: number;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [whole, setWhole] = useState(conversation > 1);
  const [portfolios, setPortfolios] = useState<
    { id: string; name: string; parentId: string | null }[]
  >([]);
  const [shares, setShares] = useState<
    { id: string; title: string; access: string; workspace: boolean }[]
  >([]);
  const [target, setTarget] = useState("own:");
  const [newPortfolio, setNewPortfolio] = useState("");
  const [format, setFormat] = useState<"markdown" | "text" | "pdf" | "eml">("markdown");
  const [withAttachments, setWithAttachments] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void mailArchiveTargets()
      .then((answer) => {
        setPortfolios(answer.portfolios);
        setShares(answer.shares);
      })
      .catch(() => undefined);
  }, []);
  const path = (id: string): string => {
    const item = portfolios.find((entry) => entry.id === id);
    if (!item) return "";
    return item.parentId ? `${path(item.parentId)} › ${item.name}` : item.name;
  };
  const targets: Target[] = [
    { key: "own:", label: t("Carpeta Personal"), shareId: null, portfolioId: null },
    ...portfolios
      .map((item) => ({
        key: `own:${item.id}`,
        label: path(item.id),
        shareId: null,
        portfolioId: item.id,
      }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    ...shares.map((share) => ({
      key: `share:${share.id}`,
      label: `${share.title} (${share.workspace ? t("espacio de trabajo") : t("compartido")})`,
      shareId: share.id,
      portfolioId: null,
    })),
  ];
  const chosen = targets.find((item) => item.key === target) ?? targets[0]!;
  const ready = message.attachments.filter(
    (item) => !item.inline && item.status === "ready",
  ).length;
  const submit = async () => {
    setBusy(true);
    setError("");
    const answer = await mailArchive({
      data: {
        messageId: message.id,
        what: attachments.length ? "attachments" : "message",
        format,
        withAttachments,
        conversation: format === "eml" && whole,
        attachmentIds: attachments,
        target: {
          shareId: chosen.shareId,
          portfolioId: chosen.portfolioId,
          newPortfolio: !chosen.shareId && newPortfolio.trim() ? newPortfolio.trim() : undefined,
        },
      },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) {
      setError(answer?.error ?? "No se pudo archivar.");
      return;
    }
    if (answer.queued)
      onDone(t("El .eml se está guardando; aparecerá en la carpeta en unos segundos."));
    else {
      onDone(t("Guardado en Grafito ({0} documentos).", { 0: answer.saved }));
      if ("documentId" in answer && answer.documentId && !chosen.shareId) {
        const docId = answer.documentId;
        // The vault reads it from the server first, then its window opens in front.
        const owner = useVault.getState().owner;
        void (owner ? syncVault(owner) : Promise.resolve()).then(() => {
          if (!useVault.getState().documents.some((item) => item.id === docId)) return;
          useVault.getState().setActive(docId);
          useDesktopWindows.getState().open({ kind: "document", docId });
        });
      }
    }
  };
  return (
    <Modal
      title={attachments.length ? t("Guardar adjunto en Grafito") : t("Archivar en Grafito")}
      onClose={onClose}
    >
      <form
        data-ui="mail-archive"
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t("Dónde")}
          <select
            aria-label={t("Dónde")}
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            className="h-10 rounded-md border border-line bg-inset px-2"
          >
            {targets.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        {!chosen.shareId ? (
          <label className="flex flex-col gap-1 text-sm">
            {t("En una carpeta nueva (opcional)")}
            <input
              value={newPortfolio}
              onChange={(event) => setNewPortfolio(event.target.value)}
              className="h-10 rounded-md border border-line bg-inset px-3"
            />
          </label>
        ) : null}
        {!attachments.length ? (
          <>
            <fieldset className="flex flex-col gap-1 text-sm">
              <legend className="mb-1">{t("Formato")}</legend>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  checked={format === "markdown"}
                  onChange={() => setFormat("markdown")}
                />
                {t("Nota Markdown")}
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  checked={format === "text"}
                  onChange={() => setFormat("text")}
                />
                {t("Texto plano (.txt)")}
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" checked={format === "pdf"} onChange={() => setFormat("pdf")} />
                {t("Documento PDF (.pdf)")}
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" checked={format === "eml"} onChange={() => setFormat("eml")} />
                {t("Mensaje original (.eml)")}
              </label>
            </fieldset>
            {format === "eml" && conversation > 1 ? (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={whole}
                  onChange={(event) => setWhole(event.target.checked)}
                />
                {t("Toda la conversación ({0} mensajes), cada uno con su original", {
                  0: conversation,
                })}
              </label>
            ) : null}
            {format !== "eml" && ready > 0 ? (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={withAttachments}
                  onChange={(event) => setWithAttachments(event.target.checked)}
                />
                {t("Guardar también los {0} adjuntos ya descargados", { 0: ready })}
              </label>
            ) : null}
          </>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={busy}
          className="h-10 self-start rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
        >
          {busy ? t("Guardando…") : t("Guardar")}
        </button>
      </form>
    </Modal>
  );
}
