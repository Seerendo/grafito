import {
  ArrowDown,
  ArrowLeft,
  BellOff,
  EllipsisVertical,
  Plus,
  SendHorizontal,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useChatLive, watchConversation } from "@/app/chat/live";
import {
  change,
  discard,
  drafts,
  loadThread,
  renewPass,
  retry,
  sawUpTo,
  send,
  trimThread,
  useChatStore,
} from "@/app/chat/store";
import { intl, t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { useCoarsePointer } from "@/app/touch";
import { useWindowInfo } from "@/app/window-context";
import { Modal } from "@/components/ui/Modal";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { attachedOf, attachFiles, clearAttached, setItems, useAttached } from "@/app/chat/attach";
import { useCan } from "@/app/permissions";
import { chatChoices } from "@/server/chat.functions";
import { VaultPicker } from "@/components/vault/VaultPicker";
import { linkPieces, MAX_TEXT, type ChatMessage, type Conversation } from "@/domain/chat";
import { chatChangeGroup, type GroupChange } from "@/server/chat.functions";
import { Members, RenameGroup } from "./ChatDialogs";
import { Attached, Extras } from "./Extras";

/** This close to the end counts as being at the end. */
const NEAR_PX = 80;
/** This close to the top the older ones are asked for. */
const OLDER_PX = 400;
/** Messages of one person closer than this go under one name. */
const TOGETHER_MS = 5 * 60_000;

/** One conversation: its messages, the newest at the bottom, and where to write. */
export function Thread({
  conversation,
  onBack,
  onGone,
}: {
  conversation: Conversation;
  onBack: () => void;
  onGone: () => void;
}) {
  const { id } = conversation;
  const thread = useChatStore((state) => state.threads[id]);
  const me = useChatLive((state) => state.me);
  const { focused } = useWindowInfo();
  const messages = thread?.messages;
  const pending = thread?.pending;
  const { pass = "", passUntil = 0 } = thread ?? {};
  const uploads = useCan("files.upload");
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [deleting, setDeleting] = useState<ChatMessage | null>(null);
  const [dialog, setDialog] = useState<"members" | "rename" | "leave" | null>(null);
  const menu = useContextMenu();
  // Where the new ones began when it was opened.
  const [firstNew] = useState(conversation.last > conversation.read ? conversation.read + 1 : null);

  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const [away, setAway] = useState(false);
  const before = useRef<{ first: number; height: number }>({ first: 0, height: 0 });

  // At the end it stays at the end; with older ones added above, what is read does not move.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const first = messages?.[0]?.seq ?? 0;
    if (atEnd.current) element.scrollTop = element.scrollHeight;
    else if (first < before.current.first)
      element.scrollTop += element.scrollHeight - before.current.height;
    before.current = { first, height: element.scrollHeight };
  }, [messages, pending]);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Read while it is in front of the person, and at the end.
  const last = conversation.last;
  const unread = last > conversation.read;
  const look = useCallback(() => {
    const shown = focused && document.visibilityState === "visible";
    watchConversation(shown && atEnd.current ? id : null);
    if (shown && atEnd.current && unread && messages?.length) sawUpTo(id, last);
  }, [focused, id, last, unread, messages]);
  useEffect(() => {
    look();
    document.addEventListener("visibilitychange", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      watchConversation(null);
    };
  }, [look]);

  // A little before the files of the conversation stop opening.
  useEffect(() => {
    if (!passUntil) return;
    const timer = setTimeout(
      () => void renewPass(id),
      Math.max(30_000, passUntil - Date.now() - 5 * 60_000),
    );
    return () => clearTimeout(timer);
  }, [id, passUntil]);

  const onScroll = () => {
    const element = box.current;
    if (!element) return;
    const end = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_PX;
    if (end !== atEnd.current) {
      atEnd.current = end;
      setAway(!end);
      if (end) trimThread(id);
      look();
    }
    if (element.scrollTop < OLDER_PX && thread?.more && !thread.loading) void loadThread(id, true);
  };
  const toEnd = () => {
    const element = box.current;
    if (element) element.scrollTop = element.scrollHeight;
  };

  const openMenu = useCallback(
    (event: React.MouseEvent, message: ChatMessage) => {
      const mine = message.authorId === me;
      menu.open(event, [
        ...(message.text
          ? [
              {
                label: t("Copiar"),
                onClick: () =>
                  void navigator.clipboard?.writeText(message.text).catch(() => undefined),
              },
            ]
          : []),
        ...(mine
          ? [
              { label: t("Editar"), onClick: () => setEditing(message) },
              { label: t("Eliminar"), danger: true, onClick: () => setDeleting(message) },
            ]
          : []),
      ]);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [me],
  );

  const act = async (what: GroupChange) => {
    const answer = await chatChangeGroup({ data: { conversationId: id, change: what } }).catch(
      () => null,
    );
    if (!answer?.ok) toast(answer?.error ?? "No se pudo completar.", "danger");
    return Boolean(answer?.ok);
  };
  const options = (event: React.MouseEvent) =>
    menu.open(event, [
      {
        label: conversation.muted ? t("Activar avisos") : t("Silenciar"),
        onClick: () => void act({ do: "mute", muted: !conversation.muted }),
      },
      ...(typeof Notification !== "undefined" && Notification.permission === "default"
        ? [
            {
              label: t("Avisar también fuera de Grafito"),
              onClick: () => void Notification.requestPermission().catch(() => undefined),
            },
          ]
        : []),
      ...(conversation.kind === "direct"
        ? []
        : [{ label: t("Personas"), onClick: () => setDialog("members") }]),
      ...(conversation.admin
        ? [{ label: t("Cambiar el nombre"), onClick: () => setDialog("rename") }]
        : []),
      ...(conversation.kind === "group"
        ? [{ label: t("Salir del grupo"), danger: true, onClick: () => setDialog("leave") }]
        : []),
    ]);

  const orphan = conversation.kind === "direct" && !conversation.peerId;
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onDragOver={(event) => {
        if (uploads && !orphan && event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onDrop={(event) => {
        if (!uploads || orphan || !event.dataTransfer.files.length) return;
        event.preventDefault();
        event.stopPropagation();
        attachFiles(id, [...event.dataTransfer.files]);
      }}
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-3">
        <button
          type="button"
          aria-label={t("Atrás")}
          onClick={onBack}
          className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg @2xl:hidden"
        >
          <ArrowLeft className="size-4" />
        </button>
        <h2 className="min-w-0 truncate text-base font-semibold">
          {conversation.name || t("Cuenta eliminada")}
        </h2>
        {conversation.muted ? (
          <BellOff aria-label={t("Silenciada")} className="size-4 shrink-0 text-faint" />
        ) : null}
        <button
          type="button"
          aria-label={t("Opciones de la conversación")}
          title={t("Opciones de la conversación")}
          onClick={options}
          className="ml-auto grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
        >
          <EllipsisVertical className="size-4" />
        </button>
      </header>
      <div className="relative min-h-0 flex-1">
        {/* Over the messages: in the middle of them it would move what is being read. */}
        {thread?.loading ? (
          <p className="pointer-events-none absolute inset-x-0 top-1 z-10 text-center text-xs text-faint">
            {t("Cargando…")}
          </p>
        ) : null}
        <div
          ref={box}
          data-ui="chat-messages"
          role="log"
          aria-label={t("Mensajes")}
          tabIndex={0}
          onScroll={onScroll}
          className="h-full overflow-y-auto px-4 py-3 outline-none [overflow-anchor:none]"
        >
          {messages && !messages.length && !pending?.length && !thread?.loading ? (
            <p className="py-6 text-center text-sm text-faint">{t("Escribe el primer mensaje.")}</p>
          ) : null}
          {messages?.map((message, index) => {
            const previous = messages[index - 1];
            const day = !previous || dayOf(previous.at) !== dayOf(message.at);
            const isNew = message.seq === firstNew;
            return (
              <Message
                key={message.seq}
                message={message}
                mine={message.authorId === me}
                day={day}
                isNew={isNew}
                headed={
                  day ||
                  isNew ||
                  previous.kind !== "text" ||
                  previous.authorId !== message.authorId ||
                  message.at - previous.at > TOGETHER_MS
                }
                pass={message.files ? pass : ""}
                onMenu={openMenu}
              />
            );
          })}
          {pending?.map((item) => (
            <div key={item.id} data-ui="chat-pending" className="mt-1 flex flex-col items-end">
              <p className="max-w-[80%] rounded-2xl bg-accent/20 px-3 py-1.5 text-sm break-words whitespace-pre-wrap text-fg opacity-70">
                {[
                  item.text,
                  ...(item.files ?? []).map((file) => file.name),
                  ...(item.items ?? []).map((one) => one.title),
                ]
                  .filter(Boolean)
                  .join("\n")}
              </p>
              {item.error ? (
                <span className="mt-0.5 text-xs text-danger">
                  {t(item.error)}{" "}
                  <button type="button" onClick={() => retry(id, item)} className="underline">
                    {t("Reintentar")}
                  </button>{" "}
                  <button type="button" onClick={() => discard(id, item.id)} className="underline">
                    {t("Descartar")}
                  </button>
                </span>
              ) : null}
            </div>
          ))}
        </div>
        {away ? (
          <button
            type="button"
            aria-label={t("Ir al final")}
            title={t("Ir al final")}
            onClick={toEnd}
            className="absolute right-4 bottom-3 grid size-10 place-items-center rounded-full border border-line bg-surface text-muted shadow-lg hover:text-fg"
          >
            <ArrowDown className="size-4" />
            {unread ? (
              <span className="absolute -top-1 -right-1 size-3 rounded-full bg-accent" />
            ) : null}
          </button>
        ) : null}
      </div>
      {orphan ? (
        <p className="shrink-0 border-t border-line p-4 text-center text-sm text-faint">
          {t("Esa cuenta ya no existe: solo puedes leer lo que se escribió.")}
        </p>
      ) : (
        <Composer
          key={editing?.id ?? "new"}
          conversationId={id}
          editing={editing}
          onDone={() => setEditing(null)}
          onSent={() => {
            atEnd.current = true;
            setAway(false);
          }}
        />
      )}
      {menu.element}
      {deleting ? (
        <Sure
          title={t("¿Eliminar el mensaje?")}
          text={t("Desaparece para todos. No se puede deshacer.")}
          action={t("Eliminar")}
          onClose={() => setDeleting(null)}
          onYes={async () => {
            const problem = await change(deleting, null);
            if (problem) toast(problem, "danger");
            setDeleting(null);
          }}
        />
      ) : null}
      {dialog === "leave" ? (
        <Sure
          title={t("¿Salir de «{0}»?", { 0: conversation.name })}
          text={t("Dejas de ver sus mensajes hasta que alguien te vuelva a añadir.")}
          action={t("Salir del grupo")}
          onClose={() => setDialog(null)}
          onYes={async () => {
            if (await act({ do: "leave" })) onGone();
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === "members" ? (
        <Members conversation={conversation} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === "rename" ? (
        <RenameGroup conversation={conversation} onClose={() => setDialog(null)} />
      ) : null}
    </div>
  );
}

const dayOf = (at: number) => new Date(at).toDateString();

function dayWords(at: number): string {
  if (dayOf(at) === dayOf(Date.now())) return t("Hoy");
  if (dayOf(at) === dayOf(Date.now() - 86_400_000)) return t("Ayer");
  return new Date(at).toLocaleDateString(intl(), { dateStyle: "full" });
}

const hour = (at: number) =>
  new Date(at).toLocaleTimeString(intl(), { hour: "2-digit", minute: "2-digit" });

/** One message. Memoized: a new one, or a letter written below, does not draw the others again. */
const Message = memo(function Message({
  message,
  mine,
  day,
  isNew,
  headed,
  pass,
  onMenu,
}: {
  message: ChatMessage;
  mine: boolean;
  day: boolean;
  isNew: boolean;
  /** It starts with who wrote it and when. */
  headed: boolean;
  /** Opens its files. */
  pass: string;
  onMenu: (event: React.MouseEvent, message: ChatMessage) => void;
}) {
  return (
    <>
      {day ? (
        <p className="my-3 text-center text-xs text-faint first-letter:uppercase">
          {dayWords(message.at)}
        </p>
      ) : null}
      {isNew ? (
        <p
          data-ui="chat-new"
          className="my-2 flex items-center gap-2 text-xs text-accent before:h-px before:flex-1 before:bg-accent/40 after:h-px after:flex-1 after:bg-accent/40"
        >
          {t("Mensajes nuevos")}
        </p>
      ) : null}
      {message.kind === "system" ? (
        <p className="my-2 text-center text-xs text-faint">{t(message.text)}</p>
      ) : (
        <div
          data-ui="chat-message"
          data-seq={message.seq}
          className={`group/message flex flex-col ${mine ? "items-end" : "items-start"} ${headed ? "mt-3" : "mt-0.5"}`}
        >
          {headed ? (
            <span className="mb-0.5 px-1 text-xs text-faint">
              {mine ? null : <span className="font-medium text-muted">{message.author} · </span>}
              {hour(message.at)}
            </span>
          ) : null}
          <span className={`flex max-w-[85%] items-center gap-1 ${mine ? "flex-row-reverse" : ""}`}>
            {message.deleted ? (
              <span className="rounded-2xl border border-line px-3 py-1.5 text-sm text-faint italic">
                {t("Mensaje eliminado")}
              </span>
            ) : (
              <>
                <span
                  data-ui="chat-bubble"
                  title={hour(message.at)}
                  onContextMenu={(event) => {
                    // Selected text or a link: the browser's own menu.
                    if (
                      !window.getSelection()?.isCollapsed ||
                      (event.target as Element).closest("a:not([data-ui=chat-picture])")
                    )
                      return;
                    onMenu(event, message);
                  }}
                  className={`min-w-0 rounded-2xl px-3 py-1.5 text-sm break-words whitespace-pre-wrap text-fg [overflow-wrap:anywhere] ${mine ? "bg-accent/20" : "bg-elevated"}`}
                >
                  {linkPieces(message.text).map((piece, index) =>
                    piece.href ? (
                      <a
                        key={index}
                        href={piece.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-accent underline"
                      >
                        {piece.text}
                      </a>
                    ) : (
                      piece.text
                    ),
                  )}
                  <Extras message={message} pass={pass} />
                  {message.editedAt ? (
                    <span className="ml-2 text-xs text-faint">{t("editado")}</span>
                  ) : null}
                </span>
                <button
                  type="button"
                  aria-label={t("Opciones del mensaje")}
                  onClick={(event) => onMenu(event, message)}
                  className="grid size-7 shrink-0 place-items-center rounded-md text-faint opacity-0 group-hover/message:opacity-100 hover:text-fg focus-visible:opacity-100 pointer-coarse:opacity-100"
                >
                  <EllipsisVertical className="size-4" />
                </button>
              </>
            )}
          </span>
        </div>
      )}
    </>
  );
});

/** Where a message is written, or one already sent is changed. */
function Composer({
  conversationId,
  editing,
  onDone,
  onSent,
}: {
  conversationId: string;
  editing: ChatMessage | null;
  onDone: () => void;
  onSent: () => void;
}) {
  const [text, setText] = useState(editing?.text ?? drafts.get(conversationId) ?? "");
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [give, setGive] = useState(true);
  const attached = useAttached(conversationId);
  const mayUpload = useCan("files.upload");
  const mayShare = useCan("notes.share");
  const input = useRef<HTMLInputElement>(null);
  const menu = useContextMenu();
  const field = useRef<HTMLTextAreaElement>(null);
  const touch = useCoarsePointer();
  useEffect(() => {
    const element = field.current;
    // On a phone the keyboard would cover the conversation that was just opened.
    if (element && (!touch || editing)) {
      element.focus();
      element.setSelectionRange(element.value.length, element.value.length);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const write = (value: string) => {
    setText(value);
    if (editing) return;
    if (value) drafts.set(conversationId, value);
    else drafts.delete(conversationId);
  };
  const uploading = attached.uploads.some((item) => !item.file && !item.error);
  const extras = attached.uploads.some((item) => item.file) || attached.items.length > 0;
  const ready = editing
    ? Boolean(text.trim() || editing.files || editing.items)
    : !uploading && Boolean(text.trim() || extras);
  const submit = async () => {
    if (!ready || busy) return;
    if (!editing) {
      onSent();
      const { uploads, items } = attachedOf(conversationId);
      send(conversationId, {
        text,
        files: uploads.flatMap((item) => (item.file ? [item.file] : [])),
        items: items.map((item) => ({
          kind: item.kind === "portfolio" ? "portfolio" : "document",
          id: item.docId,
          shareId: item.shareId,
          title: item.title,
        })),
        give: give && mayShare,
      });
      clearAttached(conversationId);
      write("");
      field.current?.focus();
      return;
    }
    if (text.trim() !== editing.text) {
      setBusy(true);
      const problem = await change(editing, text);
      setBusy(false);
      if (problem) return toast(problem, "danger");
    }
    onDone();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && editing) {
      event.stopPropagation();
      onDone();
    }
    // While an accent or a character is being composed, Enter is not «send».
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || touch) return;
    event.preventDefault();
    void submit();
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="shrink-0 border-t border-line p-3"
    >
      {editing ? (
        <p className="mb-2 flex items-center gap-2 text-xs text-muted">
          {t("Editando un mensaje")}
          <button type="button" onClick={onDone} className="text-accent hover:underline">
            {t("Cancelar")}
          </button>
        </p>
      ) : null}
      {editing ? null : (
        <Attached conversationId={conversationId} give={mayShare ? give : null} onGive={setGive} />
      )}
      <div className="flex items-end gap-2">
        {editing ? null : (
          <button
            type="button"
            aria-label={t("Adjuntar")}
            title={t("Adjuntar")}
            onClick={(event) =>
              menu.open(event, [
                ...(mayUpload
                  ? [{ label: t("Archivos del equipo"), onClick: () => input.current?.click() }]
                  : []),
                { label: t("Algo de Grafito"), onClick: () => setPicking(true) },
              ])
            }
            className="grid size-11 shrink-0 place-items-center rounded-md border border-line text-muted hover:bg-elevated hover:text-fg"
          >
            <Plus className="size-4" />
          </button>
        )}
        <input
          ref={input}
          type="file"
          multiple
          hidden
          aria-label={t("Archivos del equipo")}
          onChange={(event) => {
            attachFiles(conversationId, [...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
        <textarea
          ref={field}
          data-ui="chat-text"
          value={text}
          rows={1}
          maxLength={MAX_TEXT}
          onChange={(event) => write(event.target.value)}
          onKeyDown={onKey}
          onPaste={(event) => {
            const files = [...event.clipboardData.files];
            // Copied from a document, a picture of the text comes along: the text is what is meant.
            if (editing || !mayUpload || !files.length || event.clipboardData.getData("text"))
              return;
            event.preventDefault();
            attachFiles(conversationId, files);
          }}
          placeholder={t("Escribe un mensaje")}
          aria-label={t("Escribe un mensaje")}
          className="field-sizing-content max-h-40 min-h-11 min-w-0 flex-1 resize-none rounded-md border border-line bg-inset px-3 py-2.5 text-sm text-fg outline-none placeholder:text-faint"
        />
        <button
          type="submit"
          disabled={!ready || busy}
          aria-label={editing ? t("Guardar") : t("Enviar")}
          title={editing ? t("Guardar") : t("Enviar")}
          className="grid size-11 shrink-0 place-items-center rounded-md bg-accent text-accent-fg disabled:opacity-50"
        >
          <SendHorizontal className="size-4" />
        </button>
      </div>
      {menu.element}
      {picking ? (
        <VaultPicker
          ui="chat-vault-picker"
          title={t("Compartir algo de Grafito")}
          folders
          load={(query) => chatChoices({ data: { query } })}
          chosen={attached.items}
          onClose={() => setPicking(false)}
          onPick={(items) => {
            setItems(conversationId, items);
            setPicking(false);
            field.current?.focus();
          }}
        />
      ) : null}
    </form>
  );
}

function Sure({
  title,
  text,
  action,
  onClose,
  onYes,
}: {
  title: string;
  text: string;
  action: string;
  onClose: () => void;
  onYes: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <p className="text-sm text-muted">{text}</p>
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="h-10 rounded-md px-4 text-sm text-muted hover:text-fg"
        >
          {t("Cancelar")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onYes();
          }}
          className="h-10 rounded-md border border-danger/50 px-4 text-sm text-danger disabled:opacity-50"
        >
          {action}
        </button>
      </div>
    </Modal>
  );
}
