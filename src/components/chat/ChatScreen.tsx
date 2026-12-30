import {
  BellOff,
  ChevronDown,
  Hash,
  Lock,
  MessagesSquare,
  Plus,
  ShieldCheck,
  SquarePen,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLive } from "@/app/live";
import {
  attachChat,
  goTo,
  loadList,
  loadOnline,
  loadThread,
  putConversation,
  useChatStore,
} from "@/app/chat/store";
import { intl, t } from "@/app/i18n";
import { useWindowRefresh, useWindowView } from "@/app/window-context";
import { WindowScreen } from "@/components/chrome/WindowScreen";
import { SearchField } from "@/components/ui/SearchField";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { forgetRead, ready, searchSealed, useKeys } from "@/app/chat/keys";
import { MIN_SEARCH, shortOf, unreadOf, type ChatMessage, type Conversation } from "@/domain/chat";
import { plainOf } from "@/domain/chat-format";
import { countLabel } from "@/domain/notices";
import { chatSearch } from "@/server/chat.functions";
import { Avatar } from "@/components/ui/Avatar";
import { NewChat } from "./ChatDialogs";
import { EncryptionDialog, Protect, UnlockBar } from "./Encryption";
import { Thread } from "./Thread";
import { useConversationMenu } from "./conversation-menu";

/** How often it is asked who is there, while the window is on screen. */
const ONLINE_MS = 30_000;

/** The chat's window: the conversations, and the one that is open. On a narrow one, one or the other. */
export function ChatScreen() {
  const [place, setPlace] = useWindowView("chat");
  const id = place?.conversation ?? null;
  const conversations = useChatStore((state) => state.conversations);
  const error = useChatStore((state) => state.error);
  const guest = useChatStore((state) => state.guest);
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState<"direct" | "group" | null>(null);
  const go = useCallback(
    (conversation: string | null) =>
      setPlace({ kind: "chat", ...(conversation ? { conversation } : {}) }),
    [setPlace],
  );

  const status = useKeys((state) => state.status);
  const [encryption, setEncryption] = useState(false);
  useEffect(() => {
    const stop = attachChat();
    void ready();
    return () => {
      stop();
      forgetRead();
    };
  }, []);
  useEffect(() => {
    const ask = () => {
      if (document.visibilityState === "visible") void loadOnline();
    };
    ask();
    const timer = setInterval(ask, ONLINE_MS);
    document.addEventListener("visibilitychange", ask);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ask);
    };
  }, []);
  const hits = useHits(filter);
  const menu = useContextMenu();
  const room = useConversationMenu((gone) => gone === id && go(null));
  const onMenu = (event: React.MouseEvent, item: Conversation) =>
    room.open(
      event,
      item,
      item.id === id ? [] : [{ label: t("Abrir"), onClick: () => go(item.id) }],
    );
  useEffect(() => {
    useChatStore.setState({ current: id });
    const thread = id ? useChatStore.getState().threads[id] : null;
    if (id && !thread?.messages.length && !thread?.loading) void loadThread(id);
  }, [id]);
  useWindowRefresh(() => {
    void loadList();
    if (id) void loadThread(id);
  });

  const needle = filter.trim().toLowerCase();
  const shown = useMemo(
    () => conversations?.filter((item) => item.name.toLowerCase().includes(needle)) ?? null,
    [conversations, needle],
  );
  const current = conversations?.find((item) => item.id === id) ?? null;

  if (status === "none")
    return (
      <WindowScreen>
        <div data-ui="chat" className="min-h-0 flex-1 overflow-y-auto p-4">
          <section className="mx-auto mt-[4vh] max-w-lg rounded-xl border border-line bg-surface p-6">
            <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold">
              <ShieldCheck className="size-5 text-accent" />
              {t("Protege tus mensajes")}
            </h2>
            <Protect how="create" />
          </section>
        </div>
      </WindowScreen>
    );
  return (
    <WindowScreen>
      <UnlockBar />
      <div data-ui="chat" className="flex min-h-0 flex-1">
        <section
          aria-label={t("Conversaciones")}
          className={`min-h-0 w-full flex-col border-line bg-surface @2xl:flex @2xl:w-72 @2xl:shrink-0 @2xl:border-r @5xl:w-80 ${id ? "hidden" : "flex"}`}
        >
          <div className="flex shrink-0 items-center gap-1 p-3">
            <SearchField value={filter} onChange={setFilter} placeholder={t("Buscar en el chat")} />
            <button
              type="button"
              title={t("Cifrado del chat")}
              aria-label={t("Cifrado del chat")}
              onClick={() => setEncryption(true)}
              className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
            >
              <ShieldCheck className="size-4" />
            </button>
            <button
              type="button"
              title={t("Nueva conversación")}
              aria-label={t("Nueva conversación")}
              onClick={() => setAdding("direct")}
              className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
            >
              <SquarePen className="size-4" />
            </button>
          </div>
          <div
            data-ui="chat-list"
            onContextMenu={(event) =>
              menu.open(event, [
                { label: t("Nuevo mensaje directo"), onClick: () => setAdding("direct") },
                ...(guest ? [] : [{ label: t("Nuevo grupo"), onClick: () => setAdding("group") }]),
              ])
            }
            className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
          >
            {error && !conversations ? (
              <p className="p-3 text-sm text-danger">{t(error)}</p>
            ) : shown === null ? (
              <p className="p-3 text-sm text-faint">{t("Cargando…")}</p>
            ) : needle && shown.length === 0 && !hits ? (
              <p className="p-3 text-sm text-faint">{t("Ninguna conversación se llama así.")}</p>
            ) : (
              <>
                <Group
                  title={t("Canales y grupos")}
                  add={t("Nuevo grupo")}
                  onAdd={guest ? undefined : () => setAdding("group")}
                  items={shown.filter((item) => item.kind !== "direct")}
                  current={id}
                  onOpen={go}
                  onMenu={onMenu}
                />
                <Group
                  title={t("Mensajes directos")}
                  add={t("Nuevo mensaje directo")}
                  onAdd={() => setAdding("direct")}
                  items={shown.filter((item) => item.kind === "direct")}
                  current={id}
                  onOpen={go}
                  onMenu={onMenu}
                />
              </>
            )}
            {hits ? (
              <Hits
                found={hits}
                onOpen={({ conversationId, seq }) => {
                  // First, so the conversation does not start by reading its last messages.
                  void goTo(conversationId, seq);
                  go(conversationId);
                }}
              />
            ) : null}
          </div>
        </section>
        <section
          aria-label={t("Mensajes")}
          className={`min-h-0 min-w-0 flex-1 flex-col @2xl:flex ${id ? "flex" : "hidden"}`}
        >
          {id && current ? (
            <Thread
              key={id}
              conversation={current}
              onBack={() => go(null)}
              onGone={() => go(null)}
            />
          ) : (
            <div className="grid flex-1 place-items-center p-6 text-center text-sm text-faint">
              {id && !conversations ? (
                <p>{t("Cargando…")}</p>
              ) : (
                <div>
                  <MessagesSquare className="mx-auto mb-3 size-10" />
                  <p>
                    {id
                      ? t("Esa conversación no existe o ya no estás en ella.")
                      : conversations?.length === 0
                        ? t("Todavía no hablaste con nadie. Empieza una conversación.")
                        : t("Elige una conversación.")}
                  </p>
                  {!id && conversations?.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => setAdding("direct")}
                      className="mt-4 h-10 rounded-md bg-accent px-4 font-medium text-accent-fg"
                    >
                      {t("Nueva conversación")}
                    </button>
                  ) : null}
                  {id ? (
                    <button
                      type="button"
                      onClick={() => go(null)}
                      className="mt-3 text-accent hover:underline @2xl:hidden"
                    >
                      {t("Atrás")}
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
      {menu.element}
      {room.element}
      {encryption ? <EncryptionDialog onClose={() => setEncryption(false)} /> : null}
      {adding ? (
        <NewChat
          start={adding}
          onClose={() => setAdding(null)}
          onOpen={(conversation) => {
            // All at once: what is typed next must never go to the one that was open.
            putConversation(conversation);
            go(conversation.id);
            setAdding(null);
            setFilter("");
          }}
        />
      ) : null}
    </WindowScreen>
  );
}

const SEARCH_MS = 300;
const MOST = 20;

/** What a list of results shows of a message. */
type Hit = {
  name: string;
  message: Pick<ChatMessage, "id" | "conversationId" | "seq" | "at" | "author" | "text">;
};

/** A long text from a bit before what was looked for. */
function around(text: string, words: string): string {
  const at = text.toLowerCase().indexOf(words.toLowerCase());
  return at > 80 ? `…${text.slice(at - 40, at + 260)}` : text.slice(0, 300);
}

/**
 * `closed`: there are encrypted messages this browser could not look into. `failed`: part of the
 * search was not answered.
 */
type Found = { hits: Hit[]; closed: boolean; failed: boolean };

/** What was written with the words of the filter; null while they are too short to look for. */
function useHits(filter: string): Found | null {
  const words = filter.trim();
  const [found, setFound] = useState<Found | null>(null);
  // Once it is unlocked there is more to look into.
  const status = useKeys((state) => state.status);
  useEffect(() => {
    if (words.length < MIN_SEARCH) return;
    let alive = true;
    const timer = setTimeout(
      () =>
        void Promise.all([
          chatSearch({ data: { query: words } })
            .then((answer) => (answer.ok ? answer.hits : null))
            .catch(() => null),
          // What is encrypted, only this browser can look into.
          searchSealed(words, MOST).catch(() => null),
        ]).then(([open, sealed]) => {
          if (!alive) return;
          const { conversations } = useChatStore.getState();
          const more = (sealed?.hits ?? []).flatMap(
            ({ said, sealed: _sealed, plain: _plain, ...message }) => {
              const place = conversations?.find((item) => item.id === message.conversationId);
              return place && said !== null
                ? [{ name: place.name, message: { ...message, text: around(said, words) } }]
                : [];
            },
          );
          setFound({
            closed: Boolean(sealed?.closed),
            failed: !open || !sealed,
            hits: [...(open ?? []), ...more]
              .sort((a, b) => b.message.at - a.message.at)
              .slice(0, MOST),
          });
        }),
      SEARCH_MS,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [words, status]);
  // What was found with other words stays until the new answer comes, so the list does not blink.
  return words.length < MIN_SEARCH ? null : found;
}

function Hits({
  found: { hits, closed, failed },
  onOpen,
}: {
  found: Found;
  onOpen: (message: { conversationId: string; seq: number }) => void;
}) {
  return (
    <section aria-label={t("Mensajes encontrados")} data-ui="chat-hits" className="mt-3">
      <h3 className="px-3 pb-1 text-xs font-medium text-muted">{t("Mensajes")}</h3>
      {hits.length ? (
        <ul>
          {hits.map(({ message, name }) => (
            <li key={message.id}>
              <button
                type="button"
                onClick={() => onOpen(message)}
                className="block w-full rounded-md px-3 py-2 text-left hover:bg-elevated/60"
              >
                <span className="flex items-baseline gap-2 text-xs text-faint">
                  <span className="truncate font-medium text-muted">{name}</span>
                  <span className="ml-auto shrink-0">{shortWhen(message.at)}</span>
                </span>
                <span className="line-clamp-2 text-sm break-words text-fg">
                  {message.author}: {plainOf(message.text)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role={failed ? "alert" : undefined} className="px-3 text-sm text-faint">
          {failed
            ? t("No se pudo buscar. Comprueba la conexión y vuelve a intentarlo.")
            : closed
              ? t("Ningún mensaje de los que este navegador puede leer dice eso.")
              : t("Ningún mensaje dice eso.")}
        </p>
      )}
      {closed ? (
        <p data-ui="chat-hits-closed" className="flex gap-1.5 px-3 pt-2 text-xs text-muted">
          <Lock aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          {t("Hay mensajes cifrados que aquí no se pueden abrir: en ellos no se ha buscado.")}
        </p>
      ) : null}
    </section>
  );
}

/** The hour today, and the day before that. */
function shortWhen(at: number): string {
  const date = new Date(at);
  const today = new Date().toDateString() === date.toDateString();
  return date.toLocaleString(
    intl(),
    today ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short" },
  );
}

function previewOf({ preview, kind }: Conversation, me: string): string {
  if (!preview) return t("Sin mensajes");
  if (preview.deleted) return t("Mensaje eliminado");
  if (preview.kind === "system") return t(preview.text);
  const text = (preview.locked ? "" : plainOf(preview.text)) || t(shortOf(preview));
  if (preview.authorId === me) return t("Tú: {0}", { 0: text });
  return kind === "direct" ? text : `${preview.author}: ${text}`;
}

/** A part of the list, that folds. Folded, what has something unread is still there. */
function Group({
  title,
  add,
  items,
  current,
  onAdd,
  onOpen,
  onMenu,
}: {
  title: string;
  add: string;
  items: Conversation[];
  current: string | null;
  /** Without it, nobody adds here. */
  onAdd?: () => void;
  onOpen: (id: string) => void;
  onMenu: (event: React.MouseEvent, item: Conversation) => void;
}) {
  const [folded, setFolded] = useState(false);
  const shown = folded
    ? items.filter((item) => item.id === current || (unreadOf(item) && !item.muted))
    : items;
  return (
    <section aria-label={title} className="mb-3">
      <div className="group/title flex h-8 items-center">
        <button
          type="button"
          aria-expanded={!folded}
          onClick={() => setFolded(!folded)}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left text-xs font-semibold text-muted hover:text-fg"
        >
          <ChevronDown className={`size-3.5 shrink-0 ${folded ? "-rotate-90" : ""}`} />
          <span className="truncate">{title}</span>
        </button>
        {onAdd ? (
          <button
            type="button"
            aria-label={add}
            title={add}
            onClick={onAdd}
            className="grid size-7 shrink-0 place-items-center rounded-md text-faint hover:bg-elevated hover:text-fg"
          >
            <Plus className="size-4" />
          </button>
        ) : null}
      </div>
      <ul>
        {shown.map((item) => (
          <li key={item.id}>
            <Entry
              item={item}
              open={item.id === current}
              onOpen={() => onOpen(item.id)}
              onMenu={(event) => onMenu(event, item)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Entry({
  item,
  open,
  onOpen,
  onMenu,
}: {
  item: Conversation;
  open: boolean;
  onOpen: () => void;
  onMenu: (event: React.MouseEvent) => void;
}) {
  const me = useLive((state) => state.me);
  const online = useChatStore((state) => Boolean(item.peerId && state.online.has(item.peerId)));
  const writing = useChatStore((state) => state.typing[item.id]?.length ?? 0);
  const unread = unreadOf(item);
  const Icon = item.kind === "space" ? Hash : Users;
  const loud = unread > 0 && !item.muted;
  return (
    <button
      type="button"
      data-ui="chat-entry"
      data-conversation={item.id}
      aria-current={open}
      title={item.preview ? `${previewOf(item, me)} · ${shortWhen(item.lastAt)}` : undefined}
      onClick={onOpen}
      onContextMenu={onMenu}
      className={`flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[15px] pointer-coarse:h-11 ${open ? "bg-accent/20 text-fg" : `hover:bg-elevated ${loud ? "text-fg" : "text-muted"}`}`}
    >
      {item.kind === "direct" ? (
        <span aria-hidden className="relative shrink-0">
          <Avatar id={item.peerId ?? item.id} name={item.name} className="size-6 text-[10px]" />
          <span
            data-ui={online ? "chat-online" : undefined}
            title={online ? t("Con Grafito abierto") : undefined}
            className={`absolute -right-1 -bottom-1 size-3 rounded-full border-2 border-surface ${online ? "bg-emerald-500" : "bg-faint"}`}
          />
        </span>
      ) : (
        <Icon aria-hidden className="mx-1 size-4 shrink-0" />
      )}
      <span className={`min-w-0 truncate ${loud ? "font-semibold" : ""}`}>
        {item.name || t("Cuenta eliminada")}
      </span>
      {online ? <span className="sr-only">{t("Con Grafito abierto")}</span> : null}
      {writing ? (
        <span className="shrink-0 truncate text-xs text-faint italic">{t("Escribiendo…")}</span>
      ) : null}
      <span className="flex-1" />
      {item.muted ? (
        <BellOff aria-label={t("Silenciada")} className="size-3.5 shrink-0 text-faint" />
      ) : null}
      {unread ? (
        <span
          data-ui="chat-unread"
          className={`grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1.5 text-[11px] font-semibold ${item.muted ? "bg-inset text-muted" : "bg-accent text-accent-fg"}`}
        >
          {countLabel(unread)}
        </span>
      ) : null}
    </button>
  );
}
