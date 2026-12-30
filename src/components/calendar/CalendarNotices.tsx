import { AlarmClock, CircleAlert, X } from "lucide-react";
import { useEffect } from "react";
import { dismissNotice, startAlerts, useCalendarNotices, type Notice } from "@/app/calendar/alerts";
import { dateKey } from "@/app/calendar/dates";
import { sendWords, whenWords } from "@/app/calendar/words";
import { useDesktopWindows } from "@/app/desktop-windows";
import { t } from "@/app/i18n";
import { usePermissions } from "@/app/permissions";
import { useVault } from "@/app/vault/store";
import { PERMISSION } from "@/domain/permissions";
import type { WindowView } from "@/domain/vault/windows";

/** Alerts of events and reminders: they stay in the corner until they are seen. */
export function CalendarNotices() {
  const owner = useVault((state) => state.owner);
  const can = usePermissions();
  // The scheduled mail that did not go out is told here too.
  const allowed = can(PERMISSION.calendarUse) || can(PERMISSION.mailboxUse);
  const notices = useCalendarNotices((state) => state.notices);
  useEffect(() => {
    if (owner && allowed) return startAlerts(owner);
  }, [owner, allowed]);
  if (!notices.length) return null;
  const open = (notice: Notice) => {
    dismissNotice(notice.key);
    const view: WindowView =
      notice.kind === "failed"
        ? { kind: "mail", box: "scheduled" }
        : { kind: "calendar", view: "day", date: dateKey(new Date(notice.event.start)) };
    const windows = useDesktopWindows.getState();
    windows.setView(windows.open(view), view);
  };
  return (
    <div data-ui="calendar-notices" role="status" className="flex flex-col gap-2">
      {notices.map((notice) => {
        const failed = notice.kind === "failed";
        const title = failed ? notice.message.subject || t("(Sin asunto)") : notice.event.title;
        return (
          <div
            key={notice.key}
            data-notice={title}
            className="flex items-start gap-3 rounded-xl border border-line bg-surface p-3 text-sm shadow-2xl"
          >
            {failed ? (
              <CircleAlert className="mt-0.5 size-5 shrink-0 text-danger" />
            ) : (
              <AlarmClock className="mt-0.5 size-5 shrink-0 text-accent" />
            )}
            <button type="button" onClick={() => open(notice)} className="min-w-0 flex-1 text-left">
              {failed ? (
                <span className="block text-danger">{t("Un correo programado no se envió")}</span>
              ) : null}
              <span className="block font-semibold break-words">{title}</span>
              <span className="block text-muted first-letter:uppercase">
                {failed ? sendWords(notice.message.sendAt) : whenWords(notice.event)}
              </span>
            </button>
            <button
              type="button"
              aria-label={t("Cerrar")}
              onClick={() => dismissNotice(notice.key)}
              className="grid size-7 shrink-0 place-items-center rounded-md text-faint hover:bg-elevated hover:text-fg"
            >
              <X className="size-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
