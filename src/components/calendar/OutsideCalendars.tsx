import {
  Building2,
  CalendarPlus,
  EllipsisVertical,
  ExternalLink,
  MapPin,
  Repeat,
  X,
} from "lucide-react";
import { useState } from "react";
import {
  colorOutside,
  openCalendarThere,
  type CalendarsElsewhere,
  type OutsideCalendar,
  type OutsideEvent,
  type OutsidePlace,
} from "@/app/calendar/elsewhere";
import { dateKey } from "@/app/calendar/dates";
import { whenWords } from "@/app/calendar/words";
import type { Failed } from "@/app/elsewhere";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { NameDialog } from "./CalendarList";
import { Line, Popover, tool } from "./EventCard";

/**
 * The calendars that the person has at other instances: a group for each one, off until it is
 * chosen, and what one of their events says. They are only read here.
 */

const FAILED: Record<Failed, string> = {
  unreached: "No se llega a {0} desde este navegador. Si pide permiso para la red local, acéptalo.",
  late: "{0} tarda demasiado en responder.",
  refused: "{0} no te deja ver sus calendarios ahora.",
  unavailable: "{0} no puede responder ahora.",
  busy: "{0} tiene demasiadas consultas. Se probará de nuevo.",
  strange: "{0} respondió algo que no se entiende.",
};

export function OutsideCalendars({ places, choose, show, reload }: CalendarsElsewhere) {
  const menu = useContextMenu();
  const [painting, setPainting] = useState<OutsideCalendar | null>(null);
  /** What was just chosen, shown while it is kept. */
  const [turning, setTurning] = useState<{ id: string; on: boolean } | null>(null);
  if (!places.length) return null;
  const items = (one: OutsidePlace, calendar: OutsideCalendar) => [
    { label: t("Color"), onClick: () => setPainting(calendar) },
    {
      label: t("Abrir en {0}", { 0: one.place.name }),
      onClick: () => openCalendarThere(one.place, calendar.id),
    },
  ];
  return (
    <section data-ui="outside-calendars" className="flex flex-col gap-1">
      <h3 className="flex h-8 items-center pl-1.5 text-xs font-medium text-faint">
        {t("Otras instancias")}
      </h3>
      {places.map((one) => {
        const { place, calendars, failed, asking, more } = one;
        return (
          <div key={place.id} data-place={place.name} className="mb-1">
            <label className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md py-1 pl-1.5 text-sm hover:bg-elevated">
              <input
                type="checkbox"
                checked={turning?.id === place.id ? turning.on : place.on}
                disabled={turning !== null}
                onChange={(event) => {
                  const on = event.target.checked;
                  setTurning({ id: place.id, on });
                  void choose(place, on).then((error) => {
                    setTurning(null);
                    if (error) toast(t(error), "danger");
                  });
                }}
                className="size-4 shrink-0 accent-accent"
              />
              <Building2 aria-hidden="true" className="size-4 shrink-0 text-faint" />
              <span className="min-w-0 flex-1 truncate font-medium">{place.name}</span>
            </label>
            {place.on ? null : (
              <p className="pl-8 text-xs text-muted">
                {t(
                  "Márcala para ver aquí los calendarios que tienes allí. Esa instancia sabrá cuándo los miras.",
                )}
              </p>
            )}
            {failed ? (
              <p role="status" className="pl-8 text-xs text-danger">
                {t(FAILED[failed], { 0: place.name })}
              </p>
            ) : null}
            {more ? (
              <p className="pl-8 text-xs text-muted">
                {t("Hay más eventos de los que caben: mira menos días.")}
              </p>
            ) : null}
            {place.on && !calendars && asking ? (
              <p className="pl-8 text-xs text-muted">{t("Cargando…")}</p>
            ) : null}
            {calendars && !calendars.length && !failed ? (
              <p className="pl-8 text-xs text-muted">{t("No tienes calendarios allí.")}</p>
            ) : null}
            <ul className="pl-6">
              {calendars?.map((calendar) => (
                <li
                  key={calendar.id}
                  data-outside-calendar={calendar.name}
                  onContextMenu={(event) => menu.open(event, items(one, calendar))}
                  className="group flex items-center rounded-md hover:bg-elevated"
                >
                  <label className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-1 pl-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={calendar.shown}
                      onChange={(event) => void show(place, calendar, event.target.checked)}
                      className="size-4 shrink-0"
                      style={{ accentColor: colorOutside(calendar) }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{calendar.name}</span>
                      {calendar.owner ? (
                        <span className="block truncate text-xs text-faint">{calendar.owner}</span>
                      ) : null}
                    </span>
                  </label>
                  <button
                    type="button"
                    aria-label={t("Opciones de {0}", { 0: calendar.name })}
                    onClick={(event) => menu.open(event, items(one, calendar))}
                    className="grid size-8 shrink-0 place-items-center rounded-md text-faint group-hover:text-muted hover:text-fg"
                  >
                    <EllipsisVertical className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {menu.element}
      {painting ? (
        <NameDialog
          calendar={{
            id: painting.key,
            kind: "shared",
            name: painting.name,
            ownerName: painting.owner,
            color: painting.color,
            shown: painting.shown,
            level: "read",
          }}
          color={colorOutside(painting)}
          onClose={() => setPainting(null)}
          onSaved={() => {
            setPainting(null);
            void reload();
          }}
        />
      ) : null}
    </section>
  );
}

const act =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-elevated";

/** What an event of another instance says here. The rest is read there. */
export function OutsideCard({
  shown: { place, calendar, event },
  anchor,
  onClose,
  onCopy,
}: {
  shown: OutsideEvent;
  anchor: DOMRect;
  onClose: () => void;
  /** Null without a calendar of here to copy it to. */
  onCopy: (() => void) | null;
}) {
  const color = colorOutside(calendar);
  return (
    <Popover anchor={anchor} label={event.title} onClose={onClose}>
      <div data-ui="outside-event">
        <div className="flex justify-end px-2 pt-2">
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
          {event.repeats ? <Line icon={Repeat}>{t("Se repite")}</Line> : null}
          {event.location ? <Line icon={MapPin}>{event.location}</Line> : null}
          <Line icon={Building2}>
            {calendar.name} · {place.name}
            <span className="block text-xs text-muted">
              {t("Aquí solo se ve. La descripción se lee allí.")}
            </span>
          </Line>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                openCalendarThere(place, calendar.id, dayOf(event));
              }}
              className={act}
            >
              <ExternalLink className="size-4 shrink-0" />
              <span className="truncate">{t("Abrir en {0}", { 0: place.name })}</span>
            </button>
            {onCopy ? (
              <button type="button" onClick={onCopy} className={act}>
                <CalendarPlus className="size-4 shrink-0" />
                {t("Añadir a mi calendario")}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </Popover>
  );
}

/** The day of whoever looks, that is the week that opens there. */
function dayOf({ allDay, startDate, start }: OutsideEvent["event"]): string {
  return allDay ? startDate : dateKey(new Date(start));
}
