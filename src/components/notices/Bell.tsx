import {
  Archive,
  AtSign,
  Bell as BellIcon,
  CalendarDays,
  CircleArrowUp,
  ClipboardList,
  FolderInput,
  FolderKanban,
  Handshake,
  MessageCircle,
  MessageSquare,
  Share2,
  UserCheck,
  Users,
  Video,
  VideoOff,
  X,
  ListTodo,
  type LucideIcon,
  Boxes,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { startLive } from "@/app/live";
import { getLocale, t } from "@/app/i18n";
import {
  hideTalk,
  openTalk,
  saysTalk,
  startElsewhere,
  useElsewhere,
  useHeardUnread,
} from "@/app/news-elsewhere";
import {
  clearAll,
  countLabel,
  hideNotice,
  loadNotices,
  openNotice,
  saysNotice,
  useNotices,
} from "@/app/notices";
import { useVault } from "@/app/vault/store";
import type { Notice, NoticeKind } from "@/domain/notices";

const ICONS: Record<NoticeKind, LucideIcon> = {
  share: Share2,
  taken: UserCheck,
  form: ClipboardList,
  transfer: FolderInput,
  calendar: CalendarDays,
  comment: MessageSquare,
  mention: AtSign,
  group: Users,
  backup: Archive,
  "backup-given": Archive,
  recording: Video,
  "recording-cut": Video,
  "recording-lost": VideoOff,
  "call-planned": Video,
  "call-moved": Video,
  "call-off": VideoOff,
  "call-out": VideoOff,
  "call-soon": Video,
  federation: Handshake,
  "update-new": CircleArrowUp,
  "update-soon": CircleArrowUp,
  "update-now": CircleArrowUp,
  invite: MessageCircle,
  joined: UserCheck,
  project: FolderKanban,
  "work-assigned": ListTodo,
  "work-state": ListTodo,
  "work-approval": ListTodo,
  "work-planned": ListTodo,
  "work-approved": ListTodo,
  "work-rejected": ListTodo,
  "work-dates": ListTodo,
  "work-due": ListTodo,
  "work-due-many": ListTodo,
  "work-late": ListTodo,
  "work-late-many": ListTodo,
  "work-blocked": ListTodo,
  "work-free": ListTodo,
  "work-rule": ListTodo,
  "work-rule-paused": ListTodo,
  "stock-low": Boxes,
};

const when = (at: number) => {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(
    getLocale(),
    today
      ? { hour: "2-digit", minute: "2-digit" }
      : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
  ).format(date);
};

/** The number on an icon of the taskbar or the desktop. */
export function Count({ value, className = "" }: { value: number; className?: string }) {
  if (!value) return null;
  return (
    <span
      data-ui="count"
      className={`absolute grid h-4.5 min-w-4.5 place-items-center rounded-full bg-accent px-1 text-[11px] leading-none font-semibold text-accent-fg ${className}`}
    >
      {countLabel(value)}
    </span>
  );
}

/** The bell of the taskbar. It also keeps the connection everybody hears by. */
export function Bell() {
  const owner = useVault((state) => state.owner);
  const unread = useNotices((state) => state.unread) + useHeardUnread();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (owner) return startLive(owner);
  }, [owner]);
  useEffect(() => {
    if (owner) return startElsewhere(owner);
  }, [owner]);
  useEffect(() => {
    if (!open) return;
    void loadNotices();
    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const label = unread ? t("Notificaciones: {0} sin leer", { 0: unread }) : t("Notificaciones");
  return (
    <div ref={root} className="relative shrink-0">
      <button
        ref={button}
        type="button"
        data-ui="bell"
        data-unread={unread}
        title={label}
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="relative grid size-10 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
      >
        <BellIcon className="size-5" />
        <Count value={unread} className="top-0.5 right-0.5" />
      </button>
      {open ? <Panel onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function Panel({ onClose }: { onClose: () => void }) {
  const list = useNotices((state) => state.list);
  return (
    <section
      data-ui="notices"
      aria-label={t("Notificaciones")}
      className="fixed right-2 bottom-16 z-50 flex max-h-[min(32rem,calc(100dvh-6rem))] w-96 max-w-[calc(100vw-2.25rem)] flex-col rounded-xl border border-line bg-surface shadow-2xl"
    >
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-line px-4">
        <h2 className="font-semibold">{t("Notificaciones")}</h2>
        {list?.length ? (
          <button
            type="button"
            onClick={() => void clearAll()}
            className="h-8 rounded-md px-2 text-sm text-muted hover:bg-elevated hover:text-fg"
          >
            {t("Borrar todas")}
          </button>
        ) : null}
      </header>
      <Heard onClose={onClose} />
      {list?.length ? (
        <ul className="min-h-0 overflow-y-auto p-1">
          {list.map((notice) => (
            <li key={notice.id}>
              <button
                type="button"
                data-read={notice.read}
                onClick={() => {
                  onClose();
                  void openNotice(notice);
                }}
                className="flex w-full items-start gap-3 rounded-lg p-3 text-left text-sm hover:bg-elevated"
              >
                <Said notice={notice} />
                {notice.read ? null : (
                  <span className="mt-1.5 size-2 shrink-0 rounded-full bg-accent">
                    <span className="sr-only">{t("Sin leer")}</span>
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="p-6 text-center text-sm text-muted">
          {list ? t("No hay notificaciones.") : t("Cargando…")}
        </p>
      )}
    </section>
  );
}

/** What is unread at other instances: it stays until it is read there. */
function Heard({ onClose }: { onClose: () => void }) {
  const heard = useElsewhere((state) => state.heard);
  const talks = heard.flatMap(({ place, talks }) => talks.map((talk) => ({ place, talk })));
  if (!talks.length) return null;
  return (
    <section
      data-ui="heard"
      aria-label={t("En otras instancias")}
      className="max-h-56 shrink-0 overflow-y-auto border-b border-line p-1"
    >
      <h3 className="px-3 pt-2 pb-1 text-xs font-medium text-muted">{t("En otras instancias")}</h3>
      <ul>
        {talks.map((one) => (
          <li key={`${one.place.id}:${one.talk.id}`}>
            <button
              type="button"
              onClick={() => {
                onClose();
                openTalk(one.place, one.talk.id);
              }}
              className="flex w-full items-start gap-3 rounded-lg p-3 text-left text-sm hover:bg-elevated"
            >
              <MessageCircle className="mt-0.5 size-5 shrink-0 text-accent" />
              <span className="line-clamp-3 min-w-0 flex-1 break-words">{saysTalk(one)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Said({ notice }: { notice: Notice }) {
  const Icon = ICONS[notice.kind];
  return (
    <>
      <Icon className="mt-0.5 size-5 shrink-0 text-accent" />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-3 break-words">{saysNotice(notice)}</span>
        <span className="block text-xs text-faint">{when(notice.at)}</span>
      </span>
    </>
  );
}

/** What just arrived, for a moment, in the corner. */
export function FreshNotices() {
  const fresh = useNotices((state) => state.fresh);
  const talks = useElsewhere((state) => state.fresh);
  if (!fresh.length && !talks.length) return null;
  return (
    <div data-ui="fresh-notices" role="status" className="flex flex-col gap-2">
      {talks.map((one) => (
        <div
          key={one.id}
          data-heard={one.place.name}
          className="flex items-start gap-1 rounded-xl border border-line bg-surface p-3 text-sm shadow-2xl"
        >
          <button
            type="button"
            onClick={() => openTalk(one.place, one.talk.id)}
            className="flex min-w-0 flex-1 items-start gap-3 text-left"
          >
            <MessageCircle className="mt-0.5 size-5 shrink-0 text-accent" />
            <span className="line-clamp-3 min-w-0 flex-1 break-words">{saysTalk(one)}</span>
          </button>
          <button
            type="button"
            aria-label={t("Cerrar")}
            onClick={() => hideTalk(one.id)}
            className="grid size-7 shrink-0 place-items-center rounded-md text-faint hover:bg-elevated hover:text-fg"
          >
            <X className="size-4" />
          </button>
        </div>
      ))}
      {fresh.map((notice) => (
        <div
          key={notice.id}
          className="flex items-start gap-1 rounded-xl border border-line bg-surface p-3 text-sm shadow-2xl"
        >
          <button
            type="button"
            onClick={() => void openNotice(notice)}
            className="flex min-w-0 flex-1 items-start gap-3 text-left"
          >
            <Said notice={notice} />
          </button>
          <button
            type="button"
            aria-label={t("Cerrar")}
            onClick={() => hideNotice(notice.id)}
            className="grid size-7 shrink-0 place-items-center rounded-md text-faint hover:bg-elevated hover:text-fg"
          >
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
