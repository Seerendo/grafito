import { MessagesSquare, X } from "lucide-react";
import { useEffect } from "react";
import { dismissNotices, useChatNotices, useUnread } from "@/app/chat/live";
import { openChat } from "@/app/chat/open";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { Count } from "@/components/notices/Bell";
import { countLabel } from "@/domain/notices";
import { PERMISSION } from "@/domain/permissions";

/** «(3) Grafito» in the browser's tab. */
function titled(unread: number): void {
  const plain = document.title.replace(/^\(\+?\d+\) /, "");
  document.title = unread ? `(${countLabel(unread)}) ${plain}` : plain;
}

/** The chat in the taskbar: it says how much is unread. */
export function ChatButton() {
  const allowed = useCan(PERMISSION.chatUse);
  const unread = useUnread();
  useEffect(() => titled(allowed ? unread : 0), [unread, allowed]);
  if (!allowed) return null;
  const label = unread ? t("Chat: {0} sin leer", { 0: unread }) : t("Chat");
  return (
    <button
      type="button"
      data-ui="chat-button"
      data-unread={unread}
      title={label}
      aria-label={label}
      onClick={() => openChat()}
      className="relative grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
    >
      <MessagesSquare className="size-5" />
      <Count value={unread} className="top-0.5 right-0.5" />
    </button>
  );
}

/** The same number on the icon of the desktop. */
export function ChatCount() {
  return <Count value={useUnread()} className="top-0 -right-1" />;
}

/** What was just written to the person, for a moment, in the corner. */
export function ChatNotices() {
  const notices = useChatNotices((state) => state.notices);
  if (!notices.length) return null;
  return (
    <div data-ui="chat-notices" role="status" className="flex flex-col gap-2">
      {notices.map((notice) => (
        <div
          key={notice.id}
          className="flex items-start gap-3 rounded-xl border border-line bg-surface p-3 text-sm shadow-2xl"
        >
          <MessagesSquare className="mt-0.5 size-5 shrink-0 text-accent" />
          <button
            type="button"
            onClick={() => {
              dismissNotices(notice.conversationId);
              openChat(notice.conversationId);
            }}
            className="min-w-0 flex-1 text-left"
          >
            <span className="block truncate font-semibold">{notice.title}</span>
            <span className="line-clamp-2 break-words text-muted">{notice.text}</span>
          </button>
          <button
            type="button"
            aria-label={t("Cerrar")}
            onClick={() => dismissNotices(notice.conversationId, notice.id)}
            className="grid size-7 shrink-0 place-items-center rounded-md text-faint hover:bg-elevated hover:text-fg"
          >
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
