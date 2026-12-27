/** Hours as people log them (docs/PROJECTS-SCHEDULING.md, 5.4). Pure. */

const HOURS = "h|hr|hrs|hora|horas|hour|hours";
const MINUTES = "m|min|mins|minuto|minutos|minute|minutes";
const CLOCK = /^(\d{1,4}):([0-5]\d)$/;
const ONLY_MINUTES = new RegExp(`^(\\d{1,6}) ?(?:${MINUTES})\\.?$`);
const WITH_HOURS = new RegExp(
  `^(\\d{1,4}(?:[.,]\\d{1,2})?) ?(${HOURS})?\\.?(?: ?(\\d{1,2}) ?(?:${MINUTES})?\\.?)?$`,
);

/**
 * «2 h 30», «2h30», «1,5 h», «90 min», «2:30» as minutes. A number alone is hours, as hours are
 * logged: «8» is a day, not eight minutes. Null: nothing written; NaN: none of these.
 */
export function readHours(text: string): number | null {
  const clean = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (!clean) return null;
  const clock = CLOCK.exec(clean);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  const minutes = ONLY_MINUTES.exec(clean);
  if (minutes) return Number(minutes[1]);
  const parts = WITH_HOURS.exec(clean);
  if (!parts) return Number.NaN;
  const [, number = "", unit, rest] = parts;
  // «2 30» says nothing, and a part of an hour has no minutes after it.
  if (rest !== undefined && (!unit || /[.,]/.test(number) || Number(rest) >= 60)) return Number.NaN;
  return Math.round(Number(number.replace(",", ".")) * 60) + Number(rest ?? 0);
}

/** What is wrong with what was written for one day, as the server would say it; null, nothing. */
export function hoursFault(minutes: number | null): string | null {
  if (minutes === null) return "Escribe cuánto tiempo.";
  if (Number.isNaN(minutes))
    return "No se entiende: escribe, por ejemplo, 2 h 30, 1,5 h, 90 min o 2:30.";
  if (minutes < 1) return "Apunta al menos un minuto.";
  if (minutes > 1440) return "En un día caben como mucho 24 h.";
  return null;
}

/** Minutes as «1h 30m». */
export function showMinutes(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours && minutes ? `${hours}h ${minutes}m` : hours ? `${hours}h` : `${minutes}m`;
}
