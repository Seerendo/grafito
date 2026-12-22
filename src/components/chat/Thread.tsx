import {
  ArrowDown,
  ArrowLeft,
  BellOff,
  EllipsisVertical,
  Building2,
  Folder,
  Hash,
  ImagePlus,
  Paperclip,
  Reply,
  SendHorizontal,
  Smile,
  SmilePlus,
  Users,
  X,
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
  goTo,
  loadLater,
  loadThread,
  react,
  renewPass,
  retry,
  sawUpTo,
  send,
  tellTyping,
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
import {
  EMOJIS,
  linkPieces,
  onlyEmojis,
  MAX_TEXT,
  quoteOf,
  type ChatMessage,
  type Conversation,
  type Quote,
} from "@/domain/chat";
import { chatChangeGroup, type GroupChange } from "@/server/chat.functions";
import { Members, RenameGroup } from "./ChatDialogs";
import { Attached, Extras } from "./Extras";
import { Avatar } from "./Avatar";
import { Reactions } from "./Reactions";
import { useEmojiPicker } from "./use-emoji-picker";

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
  const later = thread?.later ?? false;
  const loading = thread?.loading ?? false;
  const uploads = useCan("files.upload");
  const touch = useCoarsePointer();
  const target = useChatStore((state) =>
    state.target?.conversationId === id ? state.target : null,
  );
  const [replying, setReplying] = useState<Quote | null>(null);
  const emojis = useEmojiPicker(t("Reaccionar"));
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [deleting, setDeleting] = useState<ChatMessage | null>(null);
  const [dialog, setDialog] = useState<"members" | "rename" | "leave" | null>(null);
  const menu = useContextMenu();
  // Where the new ones began when it was opened.
  const [firstNew] = useState(conversation.last > conversation.read ? conversation.read + 1 : null);

  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  /** The height it was last put at the end with. */
  const height = useRef(0);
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
      height.current = element.clientHeight;
      if (atEnd.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Where a search or an answer led.
  useEffect(() => {
    if (!target) return;
    const found = box.current?.querySelector<HTMLElement>(`[data-seq="${target.seq}"]`);
    useChatStore.setState({ target: null });
    if (!found) return;
    atEnd.current = false;
    found.scrollIntoView({ block: "center" });
    found.animate(
      [{ backgroundColor: "color-mix(in srgb, var(--color-accent) 30%, transparent)" }, {}],
      { duration: 2000, easing: "ease-in" },
    );
  }, [target]);

  // Read while it is in front of the person, and at the end.
  const last = conversation.last;
  const unread = last > conversation.read;
  const look = useCallback(() => {
    const shown = focused && document.visibilityState === "visible";
    watchConversation(shown && atEnd.current ? id : null);
    if (shown && atEnd.current && unread && !later && messages?.length) sawUpTo(id, last);
  }, [focused, id, last, unread, later, messages]);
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

  /** At an edge with more beyond it: read it. */
  const reach = () => {
    const element = box.current;
    // With the window minimized everything is an edge.
    if (!element?.clientHeight || !messages?.length || loading) return;
    const below = element.scrollHeight - element.scrollTop - element.clientHeight;
    if (later && below < OLDER_PX) void loadLater(id);
    else if (thread?.more && element.scrollTop < OLDER_PX) void loadThread(id, true);
  };
  // Whoever got to the edge while something else was being read does not have to move again. Only
  // when there are new messages: after a failure it would ask without end.
  useEffect(() => {
    reach();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages]);
  const onScroll = () => {
    const element = box.current;
    if (!element) return;
    // The box to write in changed its height and the browser moved this, not the person: the
    // observer puts it at the end again.
    if (atEnd.current && element.clientHeight !== height.current) return;
    const below = element.scrollHeight - element.scrollTop - element.clientHeight;
    const end = below < NEAR_PX && !later;
    if (end !== atEnd.current) {
      atEnd.current = end;
      setAway(!end);
      if (end) trimThread(id);
      look();
    }
    emojis.close();
    reach();
  };
  const toEnd = () => {
    if (later) {
      atEnd.current = true;
      setAway(false);
      void loadThread(id);
      return;
    }
    const element = box.current;
    if (element) element.scrollTop = element.scrollHeight;
  };

  const openMenu = useCallback(
    (event: React.MouseEvent, message: ChatMessage) => {
      const mine = message.authorId === me;
      menu.open(event, [
        { label: t("Responder"), onClick: () => setReplying(quoteOf(message)) },
        // On a touch screen this is the only button of the message.
        ...(touch
          ? EMOJIS.slice(0, 4).map((emoji) => ({
              label: t("Reaccionar con {0}", { 0: emoji }),
              onClick: () => void putReaction(message, emoji, true),
            }))
          : []),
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
    [me, touch],
  );

  const putReaction = useCallback(async (message: ChatMessage, emoji: string, on: boolean) => {
    const problem = await react(message, emoji, on);
    if (problem) toast(problem, "danger");
  }, []);
  const openPicker = useCallback(
    (event: React.MouseEvent, message: ChatMessage) =>
      emojis.open(event, (emoji) => {
        const mine = message.reactions?.some((item) => item.emoji === emoji && item.mine);
        void putReaction(message, emoji, !mine);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [putReaction],
  );
  const reply = useCallback((message: ChatMessage) => setReplying(quoteOf(message)), []);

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
        <KindIcon conversation={conversation} />
        <div className="min-w-0">
          <h2 className="truncate text-base leading-tight font-semibold">
            {conversation.name || t("Cuenta eliminada")}
          </h2>
          <Presence conversation={conversation} />
        </div>
        {conversation.muted ? (
          <BellOff aria-label={t("Silenciada")} className="size-4 shrink-0 text-faint" />
        ) : null}
        <span className="flex-1" />
        {conversation.kind === "direct" ? null : (
          <button
            type="button"
            aria-label={t("Personas")}
            title={t("Personas")}
            onClick={() => setDialog("members")}
            className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <Users className="size-4" />
          </button>
        )}
        <button
          type="button"
          aria-label={t("Opciones de la conversación")}
          title={t("Opciones de la conversación")}
          onClick={options}
          className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
        >
          <EllipsisVertical className="size-4" />
        </button>
      </header>
      <div className="relative min-h-0 flex-1">
        {/* Over the messages: in the middle of them it would move what is being read. */}
        {loading ? (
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
          className="h-full overflow-y-auto pt-3 pb-4 outline-none [overflow-anchor:none]"
        >
          {messages && !messages.length && !pending?.length && !loading ? (
            <p className="py-6 text-center text-sm text-faint">{t("Escribe el primer mensaje.")}</p>
          ) : null}
          {messages?.length && messages[0]!.seq > 1 && !thread?.more ? (
            <p data-ui="chat-kept" className="px-5 py-3 text-center text-xs text-faint">
              {t("Los mensajes anteriores ya no se guardan.")}
            </p>
          ) : null}
          {messages?.map((message, index) => {
            const previous = messages[index - 1];
            const day = !previous || dayOf(previous.at) !== dayOf(message.at);
            const isNew = message.seq === firstNew;
            return (
              <Message
                key={message.seq}
                message={message}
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
                onPick={openPicker}
                onReply={reply}
                onReact={putReaction}
              />
            );
          })}
          {pending?.map((item) => (
            <div key={item.id} data-ui="chat-pending" className="px-5 py-0.5 pl-17">
              <p className="text-[15px] leading-normal break-words whitespace-pre-wrap text-fg opacity-60">
                {[
                  item.text,
                  ...(item.files ?? []).map((file) => file.name),
                  ...(item.items ?? []).map((one) => one.title),
                ]
                  .filter(Boolean)
                  .join("\n")}
              </p>
              {item.error ? (
                <span className="text-xs text-danger">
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
          placeholder={
            conversation.name
              ? t("Mensaje para {0}", { 0: conversation.name })
              : t("Escribe un mensaje")
          }
          editing={editing}
          replying={editing ? null : replying}
          onReplied={() => setReplying(null)}
          onDone={() => setEditing(null)}
          onSent={() => {
            atEnd.current = true;
            setAway(false);
          }}
        />
      )}
      {menu.element}
      {emojis.element}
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

/** Under the name: who is writing, or that the other person has Grafito open. */
function Presence({ conversation }: { conversation: Conversation }) {
  const typing = useChatStore((state) => state.typing[conversation.id]);
  const online = useChatStore((state) =>
    Boolean(conversation.peerId && state.online.has(conversation.peerId)),
  );
  const names = (typing ?? []).map((item) => item.name);
  const said = names.length
    ? names.length > 1
      ? t("{0} están escribiendo…", { 0: names.join(", ") })
      : t("{0} está escribiendo…", { 0: names[0]! })
    : online
      ? t("Con Grafito abierto")
      : "";
  return said ? (
    <p data-ui="chat-presence" className="truncate text-xs text-faint">
      {said}
    </p>
  ) : null;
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
  day,
  isNew,
  headed,
  pass,
  onMenu,
  onPick,
  onReply,
  onReact,
}: {
  message: ChatMessage;
  day: boolean;
  isNew: boolean;
  /** It starts with who wrote it and when. */
  headed: boolean;
  /** Opens its files. */
  pass: string;
  onMenu: (event: React.MouseEvent, message: ChatMessage) => void;
  onPick: (event: React.MouseEvent, message: ChatMessage) => void;
  onReply: (message: ChatMessage) => void;
  onReact: (message: ChatMessage, emoji: string, on: boolean) => void;
}) {
  return (
    <>
      {day ? (
        <p className="my-3 flex items-center gap-3 px-5 text-xs font-medium text-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
          <span className="rounded-full border border-line px-3 py-1 first-letter:uppercase">
            {dayWords(message.at)}
          </span>
        </p>
      ) : null}
      {isNew ? (
        <p
          data-ui="chat-new"
          className="my-1 flex items-center gap-2 px-5 text-xs font-medium text-accent before:h-px before:flex-1 before:bg-accent/50"
        >
          {t("Mensajes nuevos")}
        </p>
      ) : null}
      {message.kind === "system" ? (
        <p className="px-5 py-1 pl-17 text-sm text-faint">{t(message.text)}</p>
      ) : (
        <div
          data-ui="chat-message"
          data-seq={message.seq}
          onContextMenu={(event) => {
            // Selected text or a link: the browser's own menu.
            if (
              message.deleted ||
              !window.getSelection()?.isCollapsed ||
              (event.target as Element).closest("a:not([data-ui=chat-picture])")
            )
              return;
            onMenu(event, message);
          }}
          className={`group/message relative flex gap-3 px-5 hover:bg-elevated/50 has-[button:focus-visible]:bg-elevated/50 ${headed ? "mt-2 pt-1.5 pb-0.5" : "py-0.5"}`}
        >
          {headed ? (
            <Avatar id={message.authorId ?? message.author} name={message.author} />
          ) : (
            <span className="w-9 shrink-0 pt-1 text-right text-[10px] text-faint tabular-nums opacity-0 select-none group-hover/message:opacity-100">
              {hour(message.at)}
            </span>
          )}
          <div className="min-w-0 flex-1">
            {headed ? (
              <p className="flex items-baseline gap-2 leading-tight">
                <span className="truncate text-[15px] font-semibold text-fg">{message.author}</span>
                <span className="shrink-0 text-xs text-faint">{hour(message.at)}</span>
              </p>
            ) : null}
            {message.deleted ? (
              <p className="text-sm text-faint italic">{t("Mensaje eliminado")}</p>
            ) : (
              <div
                data-ui="chat-body"
                className={`leading-normal break-words whitespace-pre-wrap text-fg [overflow-wrap:anywhere] ${onlyEmojis(message.text) ? "text-3xl" : "text-[15px]"}`}
              >
                {message.reply ? (
                  <Quoted
                    quote={message.reply}
                    onClick={() => void goTo(message.conversationId, message.reply!.seq)}
                  />
                ) : null}
                {linkPieces(message.text).map((piece, index) =>
                  piece.href ? (
                    <a
                      key={index}
                      href={piece.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-accent hover:underline"
                    >
                      {piece.text}
                    </a>
                  ) : (
                    piece.text
                  ),
                )}
                {message.editedAt ? (
                  <span className="ml-1.5 text-xs text-faint">({t("editado")})</span>
                ) : null}
                <Extras message={message} pass={pass} />
              </div>
            )}
            {message.reactions ? (
              <Reactions message={message} onReact={onReact} onPick={onPick} />
            ) : null}
          </div>
          {message.deleted ? null : (
            <div className="absolute -top-3.5 right-4 z-10 flex rounded-md border border-line bg-surface p-0.5 opacity-0 shadow-md group-hover/message:opacity-100 focus-within:opacity-100 pointer-coarse:top-0.5 pointer-coarse:right-1 pointer-coarse:border-transparent pointer-coarse:bg-transparent pointer-coarse:opacity-100 pointer-coarse:shadow-none">
              <button
                type="button"
                aria-label={t("Reaccionar")}
                title={t("Reaccionar")}
                onClick={(event) => onPick(event, message)}
                className={`${TOOL} pointer-coarse:hidden`}
              >
                <SmilePlus className="size-4" />
              </button>
              <button
                type="button"
                aria-label={t("Responder")}
                title={t("Responder")}
                onClick={() => onReply(message)}
                className={`${TOOL} pointer-coarse:hidden`}
              >
                <Reply className="size-4" />
              </button>
              <button
                type="button"
                aria-label={t("Opciones del mensaje")}
                title={t("Opciones del mensaje")}
                onClick={(event) => onMenu(event, message)}
                className={TOOL}
              >
                <EllipsisVertical className="size-4" />
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
});

const TOOL =
  "grid size-8 shrink-0 place-items-center rounded text-muted hover:bg-elevated hover:text-fg";

/** What kind of conversation it is, at the left of its name. */
function KindIcon({ conversation: { kind, peerId, name, id } }: { conversation: Conversation }) {
  if (kind === "direct") return <Avatar id={peerId ?? id} name={name} className="size-8 text-xs" />;
  const Icon = kind === "space" ? Hash : Users;
  return <Icon aria-hidden className="ml-1 size-5 shrink-0 text-muted" />;
}

/** What a message answers. */
function Quoted({ quote, onClick }: { quote: Quote; onClick?: () => void }) {
  const inside = (
    <>
      <span className="block truncate font-medium text-muted">{quote.author}</span>
      <span className={`line-clamp-2 ${quote.deleted ? "italic" : ""}`}>
        {quote.deleted ? t("Mensaje eliminado") : quote.text}
      </span>
    </>
  );
  const look = "block border-l-4 border-line pl-2.5 text-left text-xs whitespace-normal text-faint";
  return onClick ? (
    <button
      type="button"
      data-ui="chat-quote"
      onClick={onClick}
      className={`${look} mb-1 max-w-full hover:border-accent hover:text-muted`}
    >
      {inside}
    </button>
  ) : (
    <span className={`${look} min-w-0 flex-1`}>{inside}</span>
  );
}

/** Where a message is written, or one already sent is changed. */
function Composer({
  conversationId,
  placeholder,
  editing,
  replying,
  onReplied,
  onDone,
  onSent,
}: {
  conversationId: string;
  placeholder: string;
  editing: ChatMessage | null;
  replying: Quote | null;
  onReplied: () => void;
  onDone: () => void;
  onSent: () => void;
}) {
  const [text, setText] = useState(editing?.text ?? drafts.get(conversationId) ?? "");
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<"own" | "org" | null>(null);
  const emojis = useEmojiPicker(t("Emojis"));
  const [give, setGive] = useState(true);
  const attached = useAttached(conversationId);
  const mayUpload = useCan("files.upload");
  const mayShare = useCan("notes.share");
  const input = useRef<HTMLInputElement>(null);
  const pictures = useRef<HTMLInputElement>(null);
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
  useEffect(() => {
    if (replying) field.current?.focus();
  }, [replying]);
  const write = (value: string) => {
    setText(value);
    if (editing) return;
    if (value.trim()) tellTyping(conversationId);
    if (value) drafts.set(conversationId, value);
    else drafts.delete(conversationId);
  };
  /** Where the cursor is, as if it had been typed. */
  const insert = (emoji: string) => {
    const element = field.current;
    const start = element?.selectionStart ?? text.length;
    const next = text.slice(0, start) + emoji + text.slice(element?.selectionEnd ?? start);
    if (next.length > MAX_TEXT) return;
    write(next);
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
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
        ...(replying ? { reply: replying } : {}),
      });
      onReplied();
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
    if (event.key === "Escape" && (editing || replying)) {
      event.stopPropagation();
      if (editing) onDone();
      else onReplied();
    }
    // While an accent or a character is being composed, Enter is not «send».
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || touch) return;
    event.preventDefault();
    void submit();
  };
  const onFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
    attachFiles(conversationId, [...(event.target.files ?? [])]);
    event.target.value = "";
  };
  const tool = (label: string, Icon: typeof Smile, onClick: (event: React.MouseEvent) => void) => (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={TOOL}>
      <Icon className="size-4.5" />
    </button>
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="shrink-0 px-5 pb-4 @max-2xl:px-3 @max-2xl:pb-3"
    >
      {editing ? (
        <p className="mb-2 flex items-center gap-2 text-xs text-muted">
          {t("Editando un mensaje")}
          <button type="button" onClick={onDone} className="text-accent hover:underline">
            {t("Cancelar")}
          </button>
        </p>
      ) : null}
      {replying ? (
        <div data-ui="chat-replying" className="mb-2 flex items-center gap-2">
          <Quoted quote={replying} />
          <button
            type="button"
            aria-label={t("No responder a ese mensaje")}
            onClick={onReplied}
            className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <X className="size-4" />
          </button>
        </div>
      ) : null}
      {editing ? null : (
        <Attached conversationId={conversationId} give={mayShare ? give : null} onGive={setGive} />
      )}
      <div data-field className="rounded-lg border border-line bg-inset focus-within:border-muted">
        <input
          ref={input}
          type="file"
          multiple
          hidden
          aria-label={t("Archivos del equipo")}
          onChange={onFiles}
        />
        <input
          ref={pictures}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          aria-label={t("Imágenes del equipo")}
          onChange={onFiles}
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
          placeholder={placeholder}
          aria-label={t("Escribe un mensaje")}
          className="field-sizing-content block max-h-60 min-h-11 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[15px] leading-normal text-fg outline-none placeholder:text-faint"
        />
        <div className="flex items-center gap-0.5 p-1.5">
          {editing ? null : (
            <>
              {mayUpload ? (
                <>
                  {tool(t("Adjuntar archivos"), Paperclip, () => input.current?.click())}
                  {tool(t("Adjuntar imágenes"), ImagePlus, () => pictures.current?.click())}
                </>
              ) : null}
              {tool(t("De la Carpeta Personal"), Folder, () => setPicking("own"))}
              {tool(t("De una organización"), Building2, () => setPicking("org"))}
              <span className="mx-1 h-5 w-px bg-line" />
            </>
          )}
          {tool(t("Emojis"), Smile, (event) => emojis.open(event, insert))}
          <button
            type="submit"
            disabled={!ready || busy}
            aria-label={editing ? t("Guardar") : t("Enviar")}
            title={editing ? t("Guardar") : t("Enviar")}
            className="ml-auto grid h-8 w-10 shrink-0 place-items-center rounded-md bg-accent text-accent-fg disabled:opacity-40"
          >
            <SendHorizontal className="size-4" />
          </button>
        </div>
      </div>
      {emojis.element}
      {picking ? (
        <VaultPicker
          ui="chat-vault-picker"
          title={t("Compartir algo de Grafito")}
          folders
          load={(query) => chatChoices({ data: { query } })}
          start={picking}
          chosen={attached.items}
          onClose={() => setPicking(null)}
          onPick={(items) => {
            setItems(conversationId, items);
            setPicking(null);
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
