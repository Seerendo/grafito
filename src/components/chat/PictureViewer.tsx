import { ChevronLeft, ChevronRight, Download, Loader2, MessageSquare, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fileUrl, picturesOf, type Picture } from "@/app/chat/files";
import { goTo, loadLater, loadThread, renewPass, useChatStore } from "@/app/chat/store";
import { intl, t } from "@/app/i18n";
import type { ChatMessage } from "@/domain/chat";

/** A swipe at least this long, and more sideways than up or down, changes the picture. */
const SWIPE = 50;
/** Pages of messages one press reads looking for another picture. */
const MOST_PAGES = 10;
const NONE: ChatMessage[] = [];

/**
 * A picture of a conversation over the whole screen, and the others of it: with the arrows at
 * the sides, the arrow keys or a swipe. Past the messages that are on screen, it reads more.
 */
export function PictureViewer({
  conversationId,
  start,
  onClose,
}: {
  conversationId: string;
  start: Picture;
  onClose: () => void;
}) {
  const thread = useChatStore((state) => state.threads[conversationId]);
  const messages = thread?.messages ?? NONE;
  const pictures = useMemo(() => picturesOf(messages), [messages]);
  const [shown, setShown] = useState(start);
  const [seeking, setSeeking] = useState(false);
  const at = pictures.findIndex((item) => item.file.id === shown.file.id);
  // The one that is shown may be gone from the messages: then by where it was.
  const { seq } = shown.message;
  const before =
    at >= 0 ? pictures[at - 1] : pictures.filter((item) => item.message.seq < seq).at(-1);
  const after = at >= 0 ? pictures[at + 1] : pictures.find((item) => item.message.seq > seq);

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const step = async (by: -1 | 1) => {
    if (seeking) return;
    const next = by < 0 ? before : after;
    if (next) return setShown(next);
    const thread = () => useChatStore.getState().threads[conversationId];
    const beyond = () => (by < 0 ? thread()?.more : thread()?.later);
    if (!beyond()) return;
    setSeeking(true);
    for (let page = 0; page < MOST_PAGES && alive.current && beyond(); page++) {
      const had = thread()?.messages.length;
      await (by < 0 ? loadThread(conversationId, true) : loadLater(conversationId));
      const now = picturesOf(thread()?.messages ?? NONE);
      const found =
        by < 0
          ? now.filter((item) => item.message.seq < seq).at(-1)
          : now.find((item) => item.message.seq > seq);
      if (found) {
        if (alive.current) setShown(found);
        break;
      }
      // It could not be read: pressing again tries again.
      if (thread()?.messages.length === had) break;
    }
    if (alive.current) setSeeking(false);
  };

  const box = useRef<HTMLDivElement>(null);
  const keys = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    keys.current = (event) => {
      if (event.key === "ArrowLeft") void step(-1);
      else if (event.key === "ArrowRight") void step(1);
      else if (event.key === "Escape") onClose();
      else if (event.key === "Tab") {
        // The rest of the page is under it.
        const all = [...(box.current?.querySelectorAll<HTMLElement>("button:enabled, a") ?? [])];
        const now = all.indexOf(document.activeElement as HTMLElement);
        all[(now + (event.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
  });
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const onKey = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      back?.focus({ preventScroll: true });
    };
  }, []);

  const from = useRef<{ x: number; y: number } | null>(null);
  const pass = thread?.pass ?? "";
  const { file, message } = shown;
  const tool =
    "grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg";
  const arrow = (by: -1 | 1) => {
    const there = by < 0 ? before || thread?.more : after || thread?.later;
    if (!there) return null;
    const label = by < 0 ? t("Imagen anterior") : t("Imagen siguiente");
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        disabled={seeking}
        onClick={() => void step(by)}
        className={`absolute top-1/2 z-10 grid size-11 -translate-y-1/2 place-items-center rounded-full border border-line bg-surface/85 text-fg shadow-lg hover:bg-elevated ${by < 0 ? "left-3" : "right-3"}`}
      >
        {by < 0 ? <ChevronLeft className="size-5" /> : <ChevronRight className="size-5" />}
      </button>
    );
  };

  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-modal="true"
      aria-label={file.name}
      data-ui="chat-viewer"
      tabIndex={-1}
      className="fixed inset-0 z-50 flex flex-col bg-inset/95 text-fg outline-none"
    >
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line bg-surface px-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={file.name}>
            {file.name}
          </p>
          <p className="truncate text-xs text-faint">
            {message.author} ·{" "}
            {new Date(message.at).toLocaleString(intl(), {
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </p>
        </div>
        <button
          type="button"
          aria-label={t("Ir al mensaje")}
          title={t("Ir al mensaje")}
          onClick={() => {
            onClose();
            void goTo(conversationId, message.seq);
          }}
          className={tool}
        >
          <MessageSquare className="size-4" />
        </button>
        <a
          href={fileUrl(file.id, pass, true)}
          download={file.name}
          aria-label={t("Descargar {0}", { 0: file.name })}
          title={t("Descargar")}
          className={tool}
        >
          <Download className="size-4" />
        </a>
        <button
          type="button"
          aria-label={t("Cerrar")}
          title={t("Cerrar")}
          onClick={onClose}
          className={tool}
        >
          <X className="size-5" />
        </button>
      </header>
      <div
        className="relative min-h-0 flex-1"
        onTouchStart={(event) => {
          const touch = event.touches.length === 1 ? event.touches[0] : undefined;
          from.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
        }}
        onTouchEnd={(event) => {
          const start = from.current;
          from.current = null;
          const touch = event.changedTouches[0];
          if (!start || !touch) return;
          const dx = touch.clientX - start.x;
          if (Math.abs(dx) < SWIPE || Math.abs(dx) < 2 * Math.abs(touch.clientY - start.y)) return;
          void step(dx > 0 ? -1 : 1);
        }}
      >
        <Full key={file.id} picture={shown} pass={pass} onOutside={onClose} />
        {arrow(-1)}
        {arrow(1)}
        <p
          role="status"
          className="pointer-events-none absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border border-line bg-surface/85 px-3 py-1 text-xs text-muted empty:hidden"
        >
          {seeking ? (
            <>
              <Loader2 className="size-3.5 animate-spin" />
              {t("Buscando más imágenes…")}
            </>
          ) : at >= 0 && !thread?.more && !thread?.later ? (
            // With messages still unread, how many there are is not known.
            t("{0} de {1}", { 0: at + 1, 1: pictures.length })
          ) : null}
        </p>
      </div>
      {/* The ones beside it, so they are there when asked for. */}
      <div hidden>
        {[before, after].map((item) =>
          item && pass ? <img key={item.file.id} src={fileUrl(item.file.id, pass)} alt="" /> : null,
        )}
      </div>
    </div>,
    document.body,
  );
}

/** The picture whole, or at its size with a click. */
function Full({
  picture: { file, message },
  pass,
  onOutside,
}: {
  picture: Picture;
  pass: string;
  onOutside: () => void;
}) {
  // It keeps the pass it was drawn with: a new one would download it again.
  const [own, setOwn] = useState(pass);
  const [failed, setFailed] = useState(0);
  if ((!own || failed === 1) && pass && pass !== own) setOwn(pass);
  const [real, setReal] = useState(false);
  const [bigger, setBigger] = useState(false);
  const measure = useCallback((image: HTMLImageElement | null) => {
    if (image?.naturalWidth) setBigger(image.naturalWidth > image.clientWidth + 1);
  }, []);
  if (failed > 1)
    return (
      <p className="grid size-full place-items-center p-6 text-sm text-faint">
        {t("No se pudo mostrar la imagen.")}
      </p>
    );
  return (
    <div
      className="flex size-full overflow-auto p-2 sm:p-4"
      onClick={(event) => event.target === event.currentTarget && onOutside()}
    >
      {own ? (
        <img
          src={fileUrl(file.id, own)}
          alt={file.name}
          onLoad={(event) => measure(event.currentTarget)}
          onError={() => {
            setFailed(failed + 1);
            if (!failed) void renewPass(message.conversationId);
          }}
          onClick={() => (bigger || real) && setReal(!real)}
          className={`m-auto ${real ? "max-w-none cursor-zoom-out" : `max-h-full max-w-full object-contain ${bigger ? "cursor-zoom-in" : ""}`}`}
        />
      ) : null}
    </div>
  );
}
