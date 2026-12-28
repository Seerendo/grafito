import { formatted, type Format } from "@/domain/projects/format";

/** As if it were typed, so that Ctrl+Z takes it away. */
export function typeIn(area: HTMLTextAreaElement, from: number, to: number, words: string) {
  area.focus();
  area.setSelectionRange(from, to);
  document.execCommand(words ? "insertText" : "delete", false, words);
}

export function giveFormat(area: HTMLTextAreaElement | null, format: Format) {
  if (!area) return;
  const done = formatted(area.value, area.selectionStart, area.selectionEnd, format);
  typeIn(area, done.from, done.to, done.words);
  area.setSelectionRange(...done.select);
}
