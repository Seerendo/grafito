import { useEffect, type RefObject } from "react";
import { useVault } from "@/app/vault/store";
import { phraseSpans, placeOfPassage } from "@/domain/search-text";

/** The name of the mark in styles.css, and how long it stays. */
const MARK = "search-place";
const MARK_MS = 4000;

/** A piece of an element's text as a range, across the elements that make it up. */
function rangeOf(root: HTMLElement, start: number, end: number): Range | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let at = 0;
  let open = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.nodeValue?.length ?? 0;
    if (!open && start < at + length) {
      range.setStart(node, start - at);
      open = true;
    }
    if (open && end <= at + length) {
      range.setEnd(node, end - at);
      return range;
    }
    at += length;
  }
  return null;
}

/**
 * A note opened from the search goes to the passage that was found: the text read is scrolled to
 * it and marks it for a moment, and the text being written selects it. `text` is what the note
 * says, null while it is on its way.
 */
export function useSearchPlace(
  docId: string | null,
  text: string | null,
  read: RefObject<HTMLElement | null>,
  written?: RefObject<HTMLTextAreaElement | null>,
  /** What lies under the field with its same text and scroll: it tells where a word is. */
  layer?: RefObject<HTMLElement | null>,
): void {
  const place = useVault((state) =>
    state.searchPlace?.docId === docId ? state.searchPlace : null,
  );
  useEffect(() => {
    if (!place || text === null) return;
    const shown = read.current;
    const area = written?.current;
    if (!shown && !area) return;
    if (shown) {
      const said = shown.textContent ?? "";
      const span = placeOfPassage(said, phraseSpans(said, place.query), place.passage);
      const range = span && rangeOf(shown, span.start, span.end);
      if (range) {
        range.startContainer.parentElement?.scrollIntoView({ block: "center" });
        if (typeof Highlight !== "undefined" && CSS.highlights) {
          const mark = new Highlight(range);
          CSS.highlights.set(MARK, mark);
          window.setTimeout(() => {
            if (CSS.highlights.get(MARK) === mark) CSS.highlights.delete(MARK);
          }, MARK_MS);
        }
      }
    }
    if (area) {
      const span = placeOfPassage(area.value, phraseSpans(area.value, place.query), place.passage);
      if (span) {
        area.focus({ preventScroll: true });
        area.setSelectionRange(span.start, span.end);
        const under = layer?.current;
        const line = under && rangeOf(under, span.start, span.end)?.getBoundingClientRect();
        if (under && line)
          area.scrollTop =
            under.scrollTop + line.top - under.getBoundingClientRect().top - area.clientHeight / 3;
      }
    }
    useVault.getState().setSearchPlace(null);
  }, [place, text, read, written, layer]);
}
