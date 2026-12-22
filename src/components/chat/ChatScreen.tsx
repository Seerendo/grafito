import { BellOff, Briefcase, MessagesSquare, SquarePen, UserRound, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useChatLive } from "@/app/chat/live";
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
import { MIN_SEARCH, shortOf, unreadOf, type Conversation } from "@/domain/chat";
import { chatSearch } from "@/server/chat.functions";
import type { Hit } from "@/server/chat";
import { NewChat } from "./ChatDialogs";
import { Thread } from "./Thread";

const ICON = { direct: UserRound, group: Users, space: Briefcase };

/** How often it is asked who is there, while the window is on screen. */
const ONLINE_MS = 30_000;

/** The chat's window: the conversations, and the one that is open. On a narrow one, one or the other. */
export function ChatScreen() {
  const [place, setPlace] = useWindowView("chat");
  const id = place?.conversation ?? null;
  const conversations = useChatStore((state) => state.conversations);
  const error = useChatStore((state) => state.error);
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState(false);
  const go = useCallback(
    (conversation: string | null) =>
      setPlace({ kind: "chat", ...(conversation ? { conversation } : {}) }),
    [setPlace],
  );

  useEffect(() => attachChat(), []);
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

  return (
    <WindowScreen>
      <div data-ui="chat" className="flex min-h-0 flex-1">
        <section
          aria-label={t("Conversaciones")}
          className={`min-h-0 w-full flex-col border-line @2xl:flex @2xl:w-72 @2xl:shrink-0 @2xl:border-r @5xl:w-80 ${id ? "hidden" : "flex"}`}
        >
          <div className="flex shrink-0 items-center gap-2 p-3">
            <SearchField value={filter} onChange={setFilter} placeholder={t("Buscar en el chat")} />
            <button
              type="button"
              title={t("Nueva conversación")}
              aria-label={t("Nueva conversación")}
              onClick={() => setAdding(true)}
              className="grid size-11 shrink-0 place-items-center rounded-md bg-accent text-accent-fg"
            >
              <SquarePen className="size-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {error && !conversations ? (
              <p className="p-3 text-sm text-danger">{t(error)}</p>
            ) : shown === null ? (
              <p className="p-3 text-sm text-faint">{t("Cargando…")}</p>
            ) : shown.length === 0 && !hits ? (
              <p className="p-3 text-sm text-faint">
                {needle
                  ? t("Ninguna conversación se llama así.")
                  : t("Todavía no hablaste con nadie. Empieza una conversación.")}
              </p>
            ) : (
              <ul>
                {shown.map((item) => (
                  <li key={item.id}>
                    <Entry item={item} open={item.id === id} onOpen={() => go(item.id)} />
                  </li>
                ))}
              </ul>
            )}
            {hits ? (
              <Hits
                hits={hits}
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
                      : t("Elige una conversación.")}
                  </p>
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
      {adding ? (
        <NewChat
          onClose={() => setAdding(false)}
          onOpen={(conversation) => {
            // All at once: what is typed next must never go to the one that was open.
            putConversation(conversation);
            go(conversation.id);
            setAdding(false);
            setFilter("");
          }}
        />
      ) : null}
    </WindowScreen>
  );
}

const SEARCH_MS = 300;

/** What was written with the words of the filter; null while they are too short to look for. */
function useHits(filter: string): Hit[] | null {
  const words = filter.trim();
  const [found, setFound] = useState<{ words: string; hits: Hit[] } | null>(null);
  useEffect(() => {
    if (words.length < MIN_SEARCH) return;
    let alive = true;
    const timer = setTimeout(
      () =>
        void chatSearch({ data: { query: words } })
          .then((answer) => alive && setFound({ words, hits: answer.ok ? answer.hits : [] }))
          .catch(() => undefined),
      SEARCH_MS,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [words]);
  // What was found with other words stays until the new answer comes, so the list does not blink.
  return words.length < MIN_SEARCH ? null : (found?.hits ?? null);
}

function Hits({
  hits,
  onOpen,
}: {
  hits: Hit[];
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
                  {message.author}: {message.text}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-3 text-sm text-faint">{t("Ningún mensaje dice eso.")}</p>
      )}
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
  const text = preview.text || t(shortOf(preview));
  if (preview.authorId === me) return t("Tú: {0}", { 0: text });
  return kind === "direct" ? text : `${preview.author}: ${text}`;
}

function Entry({ item, open, onOpen }: { item: Conversation; open: boolean; onOpen: () => void }) {
  const me = useChatLive((state) => state.me);
  const online = useChatStore((state) => Boolean(item.peerId && state.online.has(item.peerId)));
  const writing = useChatStore((state) => state.typing[item.id]?.length ?? 0);
  const Icon = ICON[item.kind];
  const unread = unreadOf(item);
  return (
    <button
      type="button"
      data-ui="chat-entry"
      data-conversation={item.id}
      aria-current={open}
      onClick={onOpen}
      className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-left ${open ? "bg-elevated" : "hover:bg-elevated/60"}`}
    >
      <span
        aria-hidden
        className="relative grid size-9 shrink-0 place-items-center rounded-full bg-inset text-muted"
      >
        <Icon className="size-4" />
        {online ? (
          <span
            data-ui="chat-online"
            title={t("Con Grafito abierto")}
            className="absolute right-0 bottom-0 size-2.5 rounded-full border-2 border-surface bg-accent"
          />
        ) : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className={`truncate text-sm text-fg ${unread ? "font-semibold" : ""}`}>
            {item.name || t("Cuenta eliminada")}
          </span>
          {online ? <span className="sr-only">{t("Con Grafito abierto")}</span> : null}
          {item.muted ? (
            <BellOff aria-label={t("Silenciada")} className="size-3 shrink-0 text-faint" />
          ) : null}
          <span className="ml-auto shrink-0 text-xs text-faint">
            {item.preview ? shortWhen(item.lastAt) : ""}
          </span>
        </span>
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-xs text-muted">
            {writing ? t("Escribiendo…") : previewOf(item, me)}
          </span>
          {unread ? (
            <span
              data-ui="chat-unread"
              className={`grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1.5 text-[11px] font-semibold ${item.muted ? "bg-inset text-muted" : "bg-accent text-accent-fg"}`}
            >
              {unread > 99 ? "99+" : unread}
            </span>
          ) : null}
        </span>
      </span>
    </button>
  );
}
