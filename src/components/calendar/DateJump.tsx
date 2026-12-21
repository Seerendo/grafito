import { useEffect, useRef, useState } from "react";
import type { Mode } from "@/app/calendar/dates";
import { intl, t } from "@/app/i18n";
import { Popover } from "./EventCard";

const field = "h-10 w-full min-w-0 rounded-md border border-line bg-inset px-2";
const FIRST_YEAR = 1900;
const LAST_YEAR = 2999;

/** A year, a month of it or a day of that month: the calendar shows just that. */
export function DateJump({
  mode,
  date,
  anchor,
  onClose,
  onPick,
}: {
  mode: Mode;
  date: Date;
  anchor: DOMRect;
  onClose: () => void;
  onPick: (to: { mode: Mode; date: Date }) => void;
}) {
  const [year, setYear] = useState(String(date.getFullYear()));
  const first = useRef<HTMLInputElement>(null);
  // After the popover, which takes the focus when it opens.
  useEffect(() => first.current?.select(), []);
  // Empty: the whole year, or the whole month.
  const [month, setMonth] = useState(mode === "year" ? "" : String(date.getMonth()));
  const [day, setDay] = useState(mode === "day" ? String(date.getDate()) : "");
  const size =
    month === "" ? 0 : new Date(Number(year) || date.getFullYear(), Number(month) + 1, 0).getDate();
  // The 31st of a month that has fewer is its last day.
  const chosen = day === "" || !size ? "" : String(Math.min(Number(day), size));

  const [place] = useState(() => new DOMRect(anchor.left - 8, anchor.bottom + 6, 0, 0));

  return (
    <Popover anchor={place} label={t("Ir a una fecha")} onClose={onClose}>
      <form
        data-ui="calendar-jump"
        onSubmit={(event) => {
          event.preventDefault();
          onPick({
            mode: month === "" ? "year" : chosen === "" ? "month" : "day",
            date: new Date(Number(year), Number(month || 0), Number(chosen || 1)),
          });
        }}
        className="flex flex-col gap-3 p-4"
      >
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">{t("Año")}</span>
          <input
            type="number"
            inputMode="numeric"
            required
            ref={first}
            min={FIRST_YEAR}
            max={LAST_YEAR}
            value={year}
            onChange={(event) => setYear(event.target.value)}
            className={field}
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted">{t("Mes")}</span>
            <select
              aria-label={t("Mes")}
              value={month}
              onChange={(event) => setMonth(event.target.value)}
              className={field}
            >
              <option value="">{t("Todo el año")}</option>
              {Array.from({ length: 12 }, (_, index) => (
                <option key={index} value={index}>
                  {new Date(2024, index, 1).toLocaleDateString(intl(), { month: "long" })}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted">{t("Día")}</span>
            <select
              aria-label={t("Día")}
              value={chosen}
              disabled={!size}
              onChange={(event) => setDay(event.target.value)}
              className={`${field} disabled:opacity-50`}
            >
              <option value="">{t("Todo el mes")}</option>
              {Array.from({ length: size }, (_, index) => (
                <option key={index} value={index + 1}>
                  {index + 1}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button
          type="submit"
          className="h-10 rounded-md bg-accent text-sm font-medium text-accent-fg"
        >
          {t("Ver")}
        </button>
      </form>
    </Popover>
  );
}
