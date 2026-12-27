import {
  AlarmClock,
  AlignLeft,
  Check,
  MapPin,
  Pencil,
  Repeat,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { alertWords, ruleWords, whenWords } from "@/app/calendar/words";
import { t } from "@/app/i18n";
import type { ShownCalendar } from "@/server/calendar.functions";
import type { CalendarEvent } from "@/server/calendar-events";

/** Beside what was pressed, inside the screen; outside presses and Escape close it. */
export function Popover({
  anchor,
  label,
  onClose,
  children,
}: {
  anchor: DOMRect;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const box = ref.current!.getBoundingClientRect();
    const gap = 8;
    const right = anchor.right + gap;
    const left = anchor.left - box.width - gap;
    const x =
      right + box.width <= innerWidth - gap
        ? right
        : left >= gap
          ? left
          : Math.max(gap, (innerWidth - box.width) / 2);
    // With no room at either side it goes under it, or above.
    const beside = x === right || x === left;
    const under = anchor.bottom + gap;
    const y = beside
      ? anchor.top
      : under + box.height > innerHeight
        ? anchor.top - box.height - gap
        : under;
    setPlace({ left: x, top: Math.max(gap, Math.min(y, innerHeight - box.height - gap)) });
  }, [anchor]);
  useEffect(() => {
    ref.current?.focus();
    // A dialog opened from it is on top: what happens there is not outside.
    const down = (event: PointerEvent) => {
      const target = event.target as Element;
      if (!ref.current?.contains(target) && !target.closest('[data-ui="overlay"]')) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector('[data-ui="overlay"]')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      data-ui="dialog"
      className="fixed z-50 max-h-[80vh] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-line bg-surface text-sm shadow-2xl outline-none"
      style={{ ...place, visibility: place ? "visible" : "hidden" }}
    >
      {children}
    </div>,
    document.body,
  );
}

export function Line({ icon: Icon, children }: { icon: typeof MapPin; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-2.5">
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-faint" />
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  );
}

export const tool =
  "grid size-8 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg";

/** What an event says, with what can be done with it. */
export function EventCard({
  event,
  calendar,
  color,
  anchor,
  onClose,
  onEdit,
  onDelete,
  onDone,
}: {
  event: CalendarEvent;
  calendar: ShownCalendar | undefined;
  color: string;
  anchor: DOMRect;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onDone: (done: boolean) => void;
}) {
  const editable = calendar !== undefined && calendar.level !== "read";
  // In a calendar of several people, who wrote it; in one's own, everybody knows.
  const others = calendar?.kind !== "own" || event.author !== event.editor;
  return (
    <Popover anchor={anchor} label={event.title} onClose={onClose}>
      <div data-ui="calendar-event">
        <div className="flex items-center gap-0.5 px-2 pt-2">
          <span className="flex-1" />
          {editable ? (
            <>
              <button
                type="button"
                aria-label={t("Editar")}
                title={t("Editar")}
                onClick={onEdit}
                className={tool}
              >
                <Pencil className="size-4" />
              </button>
              <button
                type="button"
                aria-label={t("Borrar")}
                title={t("Borrar")}
                onClick={onDelete}
                className={tool}
              >
                <Trash2 className="size-4" />
              </button>
            </>
          ) : null}
          <button type="button" aria-label={t("Cerrar")} onClick={onClose} className={tool}>
            <X className="size-4" />
          </button>
        </div>
        <div className="flex flex-col gap-3 px-4 pt-1 pb-4">
          <div className="flex items-start gap-2.5">
            <span
              aria-hidden="true"
              className="mt-1.5 size-3.5 shrink-0 rounded"
              style={{ background: color }}
            />
            <div className="min-w-0 flex-1">
              <h3
                className={`text-lg leading-snug font-semibold break-words ${event.done ? "text-muted line-through" : ""}`}
              >
                {event.title}
              </h3>
              <p className="text-muted first-letter:uppercase">{whenWords(event)}</p>
            </div>
          </div>
          {event.rule ? <Line icon={Repeat}>{ruleWords(event.rule, event.startDate)}</Line> : null}
          {event.location ? <Line icon={MapPin}>{event.location}</Line> : null}
          {event.alertMinutes === null ? null : (
            <Line icon={AlarmClock}>
              {alertWords(event.alertMinutes, event.allDay)}
              {event.alertMail ? ` · ${t("también por correo")}` : ""}
            </Line>
          )}
          {event.description ? (
            <Line icon={AlignLeft}>
              <p className="max-h-48 overflow-y-auto whitespace-pre-wrap">{event.description}</p>
            </Line>
          ) : null}
          <p className="flex items-center gap-2.5 text-muted">
            <span
              aria-hidden="true"
              className="mx-1 size-2 shrink-0 rounded-full"
              style={{ background: color }}
            />
            <span className="truncate">{calendar?.name}</span>
          </p>
          {others && event.author ? (
            <Line icon={UserRound}>
              <span data-author={event.author}>{t("Lo agendó {0}", { 0: event.author })}</span>
              {event.editor && event.editor !== event.author ? (
                <span className="block text-xs text-faint">
                  {t("Lo cambió {0}", { 0: event.editor })}
                </span>
              ) : null}
            </Line>
          ) : null}
          {event.kind === "reminder" && editable ? (
            <button
              type="button"
              onClick={() => onDone(!event.done)}
              className={`mt-1 inline-flex h-10 items-center justify-center gap-2 rounded-md text-sm font-medium ${event.done ? "border border-line hover:bg-elevated" : "bg-accent text-accent-fg"}`}
            >
              {event.done ? null : <Check className="size-4" />}
              {event.done ? t("Marcar como pendiente") : t("Marcar como hecho")}
            </button>
          ) : null}
        </div>
      </div>
    </Popover>
  );
}
