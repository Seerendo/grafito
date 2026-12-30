import {
  ArrowDown,
  ArrowLeft,
  BellOff,
  EllipsisVertical,
  Hash,
  Lock,
  Reply,
  SmilePlus,
  Users,
} from "lucide-react";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { watchConversation } from "@/app/chat/live";
import { useLive } from "@/app/live";
import {
  change,
  discard,
  goTo,
  loadLater,
  loadThread,
  react,
  renewPass,
  retry,
  sawUpTo,
  trimThread,
  useChatStore,
  useDraftTurns,
} from "@/app/chat/store";
import { intl, t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { useCoarsePointer } from "@/app/touch";
import { useWindowInfo } from "@/app/window-context";
import { CallButton } from "@/components/calls/CallButton";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { attachFiles } from "@/app/chat/attach";
import { fileUrl, type Picture } from "@/app/chat/files";
import { useCan } from "@/app/permissions";
import { useWorkCodes } from "@/app/projects/codes";
import {
  EMOJIS,
  EVERYBODY,
  onlyEmojis,
  quoteOf,
  type ChatMessage,
  type Conversation,
  type Quote,
} from "@/domain/chat";
import { namedIn } from "@/domain/chat-work";
import { plainOf } from "@/domain/chat-format";
import { Extras } from "./Extras";
import { Avatar } from "@/components/ui/Avatar";
import { Composer, Quoted, TOOL } from "./Composer";
import { Padlock } from "./Encryption";
import { WithRefs } from "@/components/ui/WithRefs";
import { Formatted } from "@/components/ui/Formatted";
import { Reactions } from "./Reactions";
import { PictureViewer } from "./PictureViewer";
import { Sure } from "@/components/ui/Sure";
import { useConversationMenu } from "./conversation-menu";
import { useEmojiPicker } from "./use-emoji-picker";
import { copyText } from "@/lib/clipboard";

// Only for who has projects.
const WorkCards = lazy(() => import("./WorkCards").then((all) => ({ default: all.WorkCards })));
const ToPackage = lazy(() => import("./ToPackage").then((all) => ({ default: all.ToPackage })));
const TaskFromMessage = lazy(() =>
  import("./TaskFromMessage").then((all) => ({ default: all.TaskFromMessage })),
);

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
  const me = useLive((state) => state.me);
  const guest = useChatStore((state) => state.guest);
  const { focused } = useWindowInfo();
  const messages = thread?.messages;
  const pending = thread?.pending;
  const { pass = "", passUntil = 0 } = thread ?? {};
  const later = thread?.later ?? false;
  const loading = thread?.loading ?? false;
  const mute = conversation.posting === "read";
  const uploads = useCan("files.upload") && conversation.posting === "all";
  const touch = useCoarsePointer();
  const target = useChatStore((state) =>
    state.target?.conversationId === id ? state.target : null,
  );
  const [replying, setReplying] = useState<Quote | null>(null);
  const emojis = useEmojiPicker(t("Reaccionar"));
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [deleting, setDeleting] = useState<ChatMessage | null>(null);
  const [picture, setPicture] = useState<Picture | null>(null);
  const drafted = useDraftTurns((turns) => turns[id] ?? 0);
  const works = useWorkCodes().size > 0;
  /** A message that goes to a package: a new one, or a comment of one there is. */
  const [toWork, setToWork] = useState<{ message: ChatMessage; as: "new" | "comment" } | null>(
    null,
  );
  const menu = useContextMenu();
  // Where the new ones began when it was opened.
  const [firstNew] = useState(conversation.last > conversation.read ? conversation.read + 1 : null);

  const box = useRef<HTMLDivElement>(null);
  const inside = useRef<HTMLDivElement>(null);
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
    // What a message shows may come after it: a card, colours, a picture.
    if (inside.current) observer.observe(inside.current);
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
      const id = (event.target as Element).closest<HTMLElement>("[data-ui=chat-picture]")?.dataset
        .file;
      const file = message.files?.find((item) => item.id === id);
      menu.open(event, [
        ...(file
          ? [
              { label: t("Ver la imagen"), onClick: () => setPicture({ file, message }) },
              {
                label: t("Descargar"),
                onClick: () => {
                  const link = document.createElement("a");
                  link.href = fileUrl(
                    file.id,
                    useChatStore.getState().threads[message.conversationId]?.pass ?? "",
                    true,
                  );
                  link.download = file.name;
                  link.click();
                },
              },
            ]
          : []),
        ...(mute ? [] : [{ label: t("Responder"), onClick: () => setReplying(quoteOf(message)) }]),
        // On a touch screen this is the only button of the message.
        ...(touch && !mute
          ? EMOJIS.slice(0, 4).map((emoji) => ({
              label: t("Reaccionar con {0}", { 0: emoji }),
              onClick: () => void putReaction(message, emoji, true),
            }))
          : []),
        ...(message.text && !message.locked
          ? [
              {
                label: t("Copiar"),
                onClick: () => void copyText(message.text),
              },
              ...(works
                ? [
                    {
                      label: t("Crear una tarea"),
                      onClick: () => setToWork({ message, as: "new" }),
                    },
                    {
                      label: t("Añadir a una tarea…"),
                      onClick: () => setToWork({ message, as: "comment" }),
                    },
                  ]
                : []),
            ]
          : []),
        ...(mine
          ? [
              ...(message.locked || mute
                ? []
                : [{ label: t("Editar"), onClick: () => setEditing(message) }]),
              { label: t("Eliminar"), danger: true, onClick: () => setDeleting(message) },
            ]
          : []),
      ]);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [me, touch, mute, works],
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

  const room = useConversationMenu(onGone);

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
      <header
        onContextMenu={(event) => room.open(event, conversation)}
        className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-3"
      >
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
        <Padlock conversation={conversation} />
        <span className="flex-1" />
        {orphan ? null : <CallButton conversationId={id} mayStart={!mute} />}
        {conversation.kind === "direct" ? null : (
          <button
            type="button"
            aria-label={t("Personas")}
            title={t("Personas")}
            onClick={() => room.members(id)}
            className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <Users className="size-4" />
          </button>
        )}
        <button
          type="button"
          aria-label={t("Opciones de la conversación")}
          title={t("Opciones de la conversación")}
          onClick={(event) => room.open(event, conversation)}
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
          onContextMenu={(event) => {
            // Between the messages, where there is nothing else to ask about.
            const at = event.target as Element;
            if (!at.closest("[data-ui=chat-message], [data-ui=chat-pending], a"))
              room.open(event, conversation);
          }}
          className="h-full overflow-y-auto pt-3 pb-4 outline-none [overflow-anchor:none]"
        >
          <div ref={inside}>
            {guest && messages && !thread?.more ? (
              <p data-ui="chat-kept-here" className="px-5 py-3 text-center text-xs text-faint">
                {t("Esta conversación se guarda en esta instancia, y no en la tuya.")}
              </p>
            ) : null}
            {messages && !messages.length && !pending?.length && !loading ? (
              <p className="py-6 text-center text-sm text-faint">
                {t("Escribe el primer mensaje.")}
              </p>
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
                  onPicture={setPicture}
                  me={me}
                  mute={mute}
                />
              );
            })}
            {pending?.map((item) => (
              <div key={item.id} data-ui="chat-pending" className="px-5 py-0.5 pl-17">
                <div className="text-[15px] leading-normal break-words whitespace-pre-wrap text-fg opacity-60">
                  <Formatted text={item.text} mentions={item.mentions} me={me} />
                  {[
                    ...(item.files ?? []).map((file) => file.name),
                    ...(item.items ?? []).map((one) => one.title),
                  ].map((name, index) => (
                    <span key={index} className="block">
                      {name}
                    </span>
                  ))}
                </div>
                {item.error ? (
                  <span className="text-xs text-danger">
                    {t(item.error)}{" "}
                    <button type="button" onClick={() => retry(id, item)} className="underline">
                      {t("Reintentar")}
                    </button>{" "}
                    <button
                      type="button"
                      onClick={() => discard(id, item.id)}
                      className="underline"
                    >
                      {t("Descartar")}
                    </button>
                  </span>
                ) : null}
              </div>
            ))}
          </div>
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
      ) : mute ? (
        <p
          data-ui="chat-read-only"
          className="shrink-0 border-t border-line p-4 text-center text-sm text-faint"
        >
          {t("En este canal solo puedes leer.")}
        </p>
      ) : (
        <Composer
          key={editing?.id ?? `new ${drafted}`}
          conversation={conversation}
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
      {room.element}
      {toWork ? (
        <Suspense>
          {toWork.as === "new" ? (
            <TaskFromMessage message={toWork.message} mute={mute} onClose={() => setToWork(null)} />
          ) : (
            <ToPackage
              text={`${t("{0} en el chat:", { 0: toWork.message.author })}\n${plainOf(toWork.message.text)}`}
              onClose={() => setToWork(null)}
            />
          )}
        </Suspense>
      ) : null}
      {picture ? (
        <PictureViewer conversationId={id} start={picture} onClose={() => setPicture(null)} />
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
  onPicture,
  me,
  mute,
}: {
  me: string;
  /** Only reads here. */
  mute: boolean;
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
  onPicture: (picture: Picture) => void;
}) {
  const codes = useWorkCodes();
  const refs = useMemo(
    () => (message.deleted || message.locked ? [] : namedIn(message.text, message.mentions, codes)),
    [message, codes],
  );
  const named =
    message.authorId !== me && message.mentions?.some(({ id }) => id === me || id === EVERYBODY);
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
        <p className="px-5 py-1 pl-17 text-sm text-faint">
          <WithRefs text={t(message.text)} />
        </p>
      ) : (
        <div
          data-ui="chat-message"
          data-seq={message.seq}
          onContextMenu={(event) => {
            // Selected text or a link: the browser's own menu.
            if (
              message.deleted ||
              !window.getSelection()?.isCollapsed ||
              (event.target as Element).closest("a")
            )
              return;
            onMenu(event, message);
          }}
          data-mentioned={named || undefined}
          className={`group/message relative flex gap-3 px-5 hover:bg-elevated/50 has-[button:focus-visible]:bg-elevated/50 data-mentioned:bg-accent/10 ${headed ? "mt-2 pt-1.5 pb-0.5" : "py-0.5"}`}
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
              <p className="flex items-baseline gap-2 leading-tight pointer-coarse:pr-10">
                <span className="truncate text-[15px] font-semibold text-fg">{message.author}</span>
                <span className="shrink-0 text-xs text-faint">{hour(message.at)}</span>
              </p>
            ) : null}
            {message.deleted ? (
              <p className="text-sm text-faint italic">{t("Mensaje eliminado")}</p>
            ) : (
              <div
                data-ui="chat-body"
                className={`leading-normal break-words whitespace-pre-wrap text-fg [overflow-wrap:anywhere] ${!message.locked && onlyEmojis(message.text) ? "text-3xl" : "text-[15px]"}`}
              >
                {message.reply ? (
                  <Quoted
                    quote={message.reply}
                    onClick={() => void goTo(message.conversationId, message.reply!.seq)}
                  />
                ) : null}
                {message.locked ? (
                  <span
                    data-ui="chat-locked"
                    className="flex items-center gap-1.5 text-sm text-faint"
                  >
                    <Lock className="size-3.5 shrink-0" />
                    {t("Mensaje cifrado: aquí falta su clave")}
                  </span>
                ) : (
                  <Formatted text={message.text} mentions={message.mentions} me={me} />
                )}
                {message.editedAt ? (
                  <span className="ml-1.5 text-xs text-faint">({t("editado")})</span>
                ) : null}
                <Extras message={message} pass={pass} onPicture={onPicture} />
                {refs.length ? (
                  <Suspense>
                    <WorkCards refs={refs} />
                  </Suspense>
                ) : null}
              </div>
            )}
            {message.reactions ? (
              <Reactions message={message} onReact={onReact} onPick={onPick} />
            ) : null}
          </div>
          {message.deleted ? null : (
            <div className="absolute -top-3.5 right-4 z-10 flex rounded-md border border-line bg-surface p-0.5 opacity-0 shadow-md group-hover/message:opacity-100 focus-within:opacity-100 pointer-coarse:top-0.5 pointer-coarse:right-1 pointer-coarse:border-transparent pointer-coarse:bg-transparent pointer-coarse:opacity-100 pointer-coarse:shadow-none">
              {mute ? null : (
                <>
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
                </>
              )}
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

/** What kind of conversation it is, at the left of its name. */
function KindIcon({ conversation: { kind, peerId, name, id } }: { conversation: Conversation }) {
  if (kind === "direct") return <Avatar id={peerId ?? id} name={name} className="size-8 text-xs" />;
  const Icon = kind === "space" ? Hash : Users;
  return <Icon aria-hidden className="ml-1 size-5 shrink-0 text-muted" />;
}
