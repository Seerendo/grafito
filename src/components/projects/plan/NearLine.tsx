import { t } from "@/app/i18n";
import { showDay } from "@/app/projects/look";
import { nearLine } from "@/domain/projects/near-line";
import type { ReadPackage } from "@/server/projects/package-parts";

/** What a package waits for, itself, and what waits for it, on one line of time. */
export function NearLine({ pkg, onOpen }: { pkg: ReadPackage; onOpen: (ref: string) => void }) {
  const sideOf = (back: boolean) =>
    pkg.dependencies
      .filter((one) => !!one.back === back)
      .map(({ other }) => ({
        id: other.id,
        ref: other.ref,
        title: other.title,
        start: other.startDate,
        finish: other.endDate,
      }));
  const rows = [
    ...sideOf(false),
    { id: pkg.id, ref: pkg.ref, title: pkg.title, start: pkg.startDate, finish: pkg.endDate },
    ...sideOf(true),
  ];
  const line = rows.length > 1 ? nearLine(rows) : null;
  if (!line) return null;
  const bars = new Map(line.bars.map((bar) => [bar.id, bar]));
  return (
    <figure data-ui="near-line" className="grid gap-2 rounded-xl border border-line p-3 text-sm">
      <figcaption className="text-muted">{t("Antes y después, en el tiempo")}</figcaption>
      <ol className="grid gap-1">
        {rows.map((row) => {
          const bar = bars.get(row.id);
          const own = row.id === pkg.id;
          const says = bar
            ? [...new Set([showDay(row.start), showDay(row.finish)])].filter(Boolean).join(" – ")
            : t("Sin fechas");
          const name = (
            <>
              <span className="mr-2 font-mono text-xs text-muted">{row.ref}</span>
              {row.title}
            </>
          );
          return (
            <li
              key={row.id}
              data-own={own || undefined}
              className="grid items-center gap-x-3 gap-y-1 @2xl:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]"
            >
              {own ? (
                <span className="truncate font-medium">{name}</span>
              ) : (
                <button
                  type="button"
                  title={row.title}
                  onClick={() => onOpen(row.ref)}
                  className="min-h-9 truncate text-left hover:underline"
                >
                  {name}
                </button>
              )}
              <span className="grid gap-1">
                {bar ? (
                  <span aria-hidden="true" className="relative h-2 rounded-full bg-inset">
                    <span
                      style={{ left: `${bar.from}%`, width: `max(${bar.wide}%, 0.5rem)` }}
                      className={`absolute inset-y-0 max-w-full rounded-full ${own ? "bg-accent" : "bg-muted"}`}
                    />
                  </span>
                ) : null}
                <span className="text-xs text-muted">{says}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </figure>
  );
}
