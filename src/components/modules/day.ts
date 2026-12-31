/** A day as it is written: 5/3/1984, 05-03-1984 or 05031984, always the day first. */
export function readDay(text: string): string | null {
  const said = text.trim();
  if (!said) return "";
  const found =
    /^(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{4})$/.exec(said) ?? /^(\d\d)(\d\d)(\d{4})$/.exec(said);
  if (!found) return null;
  const [, day, month, year] = found;
  const iso = `${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}
export const writeDay = (day: string): string => day.split("-").reverse().join("/");
