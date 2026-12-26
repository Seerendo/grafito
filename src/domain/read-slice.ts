/** Characters of one document sent to the model in a single read. */
export const READ_SLICE = 4_000;

/** Offsets count UTF-16 units. A boundary must not split a surrogate pair. */
function insidePair(text: string, at: number): boolean {
  const left = text.charCodeAt(at - 1);
  const right = text.charCodeAt(at);
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff;
}

/**
 * A window of document text. The model can ask for the next window with offset instead of
 * receiving the whole file.
 */
export function readSlice(
  text: string,
  offset: number,
  size = READ_SLICE,
): { content: string; offset: number; length: number; truncated: boolean } {
  const length = text.length;
  let start = Number.isInteger(offset) && offset > 0 ? Math.min(offset, length) : 0;
  if (insidePair(text, start)) start -= 1;
  let end = start + size;
  // A one-unit window still needs to make progress on a two-unit character.
  if (insidePair(text, end)) end += size === 1 ? 1 : -1;
  const content = text.slice(start, end);
  return {
    content,
    offset: start,
    length,
    truncated: start + content.length < length,
  };
}
