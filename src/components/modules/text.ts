import { intl } from "@/app/i18n";

/** What the windows of the modules share. */
export const PLAIN =
  "inline-flex h-11 items-center justify-center gap-2 rounded-md border border-line px-4 text-sm hover:bg-elevated disabled:opacity-60";
export const PRIMARY =
  "inline-flex h-11 items-center justify-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-60";
/** The buttons of the bar of a list. */
export const BAR =
  "inline-flex h-11 items-center justify-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-elevated disabled:opacity-60 @3xl:h-9";
export const LIST = "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface";

export const moment = (at: number) =>
  new Date(at).toLocaleString(intl(), { dateStyle: "medium", timeStyle: "short" });
