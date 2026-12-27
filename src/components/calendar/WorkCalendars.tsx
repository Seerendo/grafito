import { useState, type ReactNode } from "react";
import { ChevronRight, CircleDot, ExternalLink, FolderKanban, X } from "lucide-react";
import { useDesktopWindows } from "@/app/desktop-windows";
import { ownColor } from "@/app/calendar/entry";
import { asDays, WORK_KIND, type ShownWork, type WorkDates } from "@/app/calendar/work-dates";
import { whenWords } from "@/app/calendar/words";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import type { WorkCalendar } from "@/server/projects/work-calendar";
import { Line, Popover, tool } from "./EventCard";

/** The dates of the projects: which ones are seen, and what one of them says. */

const GROUPS: { kind: WorkCalendar["kind"]; name: string }[] = [
  { kind: "project", name: "Por proyecto" },
  { kind: "team", name: "Por equipo" },
  { kind: "org", name: "Por organización" },
];

export function WorkCalendars({ calendars, more, show }: WorkDates) {
  if (!calendars.length) return null;
  const row = (one: WorkCalendar) => (
    <li key={one.id} data-work-calendar={one.name} className="rounded-md hover:bg-elevated">
      <label className="flex min-h-9 cursor-pointer items-center gap-2.5 py-1 pl-1.5 text-sm">
        <input
          type="checkbox"
          checked={one.shown}
          onChange={(event) =>
            void show(one, event.target.checked).then((error) => {
              if (error) toast(t(error), "danger");
            })
          }
          className="size-4 shrink-0"
          style={{ accentColor: ownColor(one.id) }}
        />
        <span className="min-w-0 flex-1 truncate">
          {one.kind === "me" ? t(one.name) : one.name}
        </span>
      </label>
    </li>
  );
  return (
    <section data-ui="work-calendars" className="flex flex-col gap-1">
      <h3 className="flex h-8 items-center pl-1.5 text-xs font-medium text-faint">
        {t("Proyectos")}
      </h3>
      <ul>{calendars.filter((one) => one.kind === "me").map(row)}</ul>
      {GROUPS.map(({ kind, name }) => {
        const own = calendars.filter((one) => one.kind === kind);
        if (!own.length) return null;
        return (
          <Group key={kind} name={name} shown={own.some((one) => one.shown)}>
            {own.map(row)}
          </Group>
        );
      })}
      {more ? (
        <p className="pl-1.5 text-xs text-muted">
          {t("Hay más fechas de las que caben: mira menos días.")}
        </p>
      ) : null}
    </section>
  );
}

/** Changed where it is: a package, in its page. */
export function WorkCard({
  shown: { date, calendar },
  anchor,
  onClose,
}: {
  shown: ShownWork;
  anchor: DOMRect;
  onClose: () => void;
}) {
  const work = date.kind !== "sprint" && date.kind !== "version";
  const open = () => {
    onClose();
    useDesktopWindows.getState().open(
      work
        ? { kind: "projects", work: date.ref }
        : {
            kind: "projects",
            project: date.ref,
            tab: date.kind === "sprint" ? "sprints" : "versiones",
          },
    );
  };
  return (
    <Popover anchor={anchor} label={date.title} onClose={onClose}>
      <div data-ui="work-date">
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
              style={{ background: ownColor(calendar.id) }}
            />
            <div className="min-w-0 flex-1">
              <h3
                className={`text-lg leading-snug font-semibold break-words ${date.done ? "text-muted line-through" : ""}`}
              >
                {date.title}
              </h3>
              <p className="text-muted first-letter:uppercase">{whenWords(asDays(date))}</p>
            </div>
          </div>
          <Line icon={CircleDot}>
            {[t(WORK_KIND[date.kind]), date.state ? t(date.state) : ""].filter(Boolean).join(" · ")}
          </Line>
          <Line icon={FolderKanban}>
            {date.project} · {date.ref}
            <span className="block text-xs text-muted">
              {t("Sus fechas se cambian en el proyecto.")}
            </span>
          </Line>
          <button
            type="button"
            onClick={open}
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-elevated"
          >
            <ExternalLink className="size-4 shrink-0" />
            {work ? t("Abrir el paquete") : t("Abrir el proyecto")}
          </button>
        </div>
      </div>
    </Popover>
  );
}

/** Open from the start when something of it is shown; then, as it is left. */
function Group({ name, shown, children }: { name: string; shown: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(shown);
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group/kind"
    >
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1 rounded-md pl-1 text-sm text-muted hover:bg-elevated">
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 group-open/kind:rotate-90" />
        {t(name)}
      </summary>
      <ul className="pl-4">{children}</ul>
    </details>
  );
}
