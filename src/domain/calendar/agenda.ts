type Source = {
  id: string;
  name: string;
  kind: "own" | "shared" | "org" | "scheduled" | "mail";
  level: "read" | "edit" | "manage";
  shown: boolean;
  ownerName: string;
};

/** The mail editor must only offer calendars explicitly shown and writable. */
export function agendaTargets(calendars: readonly Source[]) {
  return calendars
    .filter((item) => item.kind === "mail" && item.shown && item.level === "edit")
    .map(({ id, name, ownerName }) => ({ id, name, accountEmail: ownerName }));
}

/** A rolling week in local dates, including today, even across a clock change. */
export function agendaRange(day: Date) {
  const at = (offset: number) =>
    new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset);
  return { from: at(0), to: at(7), days: 7 };
}
