import { t } from "@/app/i18n";
import { showDay } from "@/app/projects/look";
import { VERSION_STATE } from "@/app/projects/setup";
import { datesText, progressText, warningsOf } from "@/app/projects/versions";
import { localDay } from "@/app/projects/work";
import { addDays, dayNumber } from "@/domain/calendar/time";
import { roadmapDays, roadmapOf } from "@/domain/projects/releases";
import type { Method } from "@/server/projects/progress";
import type { ProjectVersion } from "@/server/projects/versions";

/** The first of each month, or of each quarter or year when they would not fit. */
function monthsOf(from: string, to: string): string[] {
  const months: string[] = [];
  let at = `${from.slice(0, 7)}-01`;
  while (at <= to && months.length < 1200) {
    if (at >= from) months.push(at);
    at = `${addDays(`${at.slice(0, 7)}-28`, 4).slice(0, 7)}-01`;
  }
  const every = [1, 3, 6, 12, 60].find((step) => months.length / step <= 8) ?? 120;
  return months.filter((day) => {
    const month = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
    return month % every === 0;
  });
}

/**
 * The versions along time: a strip from the start of each to its target date with its progress
 * inside, or a mark on that date. Only where there is room; each one is also in the list, in words.
 */
export function Roadmap({
  versions,
  method,
  onOpen,
}: {
  versions: ProjectVersion[];
  method: Method;
  onOpen: (id: string) => void;
}) {
  const today = localDay();
  const { placed, undated } = roadmapOf(versions);
  if (!placed.length)
    return (
      <p className="text-sm text-muted">
        {t("Pon a una versión su fecha prevista y saldrá aquí, en el tiempo.")}
      </p>
    );
  const days = roadmapDays(placed, today).sort();
  const span = Math.max(14, dayNumber(days.at(-1)!) - dayNumber(days[0]!));
  // Some air at both ends, so that a mark on the last day is seen whole.
  const air = Math.ceil(span * 0.04);
  const from = addDays(days[0]!, -air);
  const total = span + air * 2;
  const at = (day: string) => ((dayNumber(day) - dayNumber(from)) / total) * 100;
  const by = new Map(versions.map((one) => [one.id, one]));
  return (
    <div data-ui="roadmap" className="hidden gap-2 @2xl:grid">
      <div className="relative rounded-xl border border-line bg-surface pt-8 pb-3">
        <div aria-hidden="true" className="absolute inset-y-0 right-4 left-48">
          {monthsOf(from, addDays(from, total)).map((day) => (
            <div
              key={day}
              className="absolute inset-y-0 border-l border-line pl-1 text-xs text-muted"
              style={{ left: `${at(day)}%` }}
            >
              <span className="relative top-2 whitespace-nowrap">
                {showDay(day).replace(/^\S+\s/, "")}
              </span>
            </div>
          ))}
          <div
            className="absolute inset-y-0 border-l-2 border-danger/70"
            style={{ left: `${at(today)}%` }}
          />
        </div>
        <ul className="relative grid gap-1">
          {placed.map((place) => {
            const version = by.get(place.id)!;
            const percent = version.progress.percent ?? 0;
            const said = [
              version.name,
              t(VERSION_STATE[version.state]),
              datesText(version),
              progressText(version, method),
              ...warningsOf(version),
            ].join(" · ");
            return (
              <li key={place.id}>
                <button
                  type="button"
                  onClick={() => onOpen(place.id)}
                  aria-label={said}
                  title={said}
                  className="relative flex h-10 w-full items-center text-left text-sm hover:bg-elevated/60"
                >
                  <span className="w-48 shrink-0 truncate px-4">{version.name}</span>
                  <span className="relative mr-4 h-full flex-1">
                    {place.kind === "strip" ? (
                      <span
                        className="absolute top-2.5 h-5 min-w-1 overflow-hidden rounded border border-accent bg-inset"
                        style={{
                          left: `${at(place.start)}%`,
                          width: `${at(addDays(place.finish, 1)) - at(place.start)}%`,
                        }}
                      >
                        <span
                          className="block h-full bg-accent/60"
                          style={{ width: `${percent}%` }}
                        />
                      </span>
                    ) : (
                      <span
                        className="absolute top-3 size-4 -translate-x-1/2 rotate-45 border-2 border-accent bg-inset"
                        style={{ left: `${at(place.finish)}%` }}
                      />
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      <p className="text-xs text-muted">
        {t("La raya vertical es hoy; lo relleno de cada franja, su avance.")}{" "}
        {undated.length ? t("Sin fecha y fuera del dibujo: {0}.", { 0: undated.length }) : null}
      </p>
    </div>
  );
}
