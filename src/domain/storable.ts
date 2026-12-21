/**
 * Text as Postgres can keep it: without the null character, and without half of a pair of
 * surrogates (an emoji cut in two), which jsonb refuses. One such character in a message or a
 * note would otherwise fail everything saved with it.
 */
export function storableText(text: string): string {
  return text.replace(/\p{Surrogate}/gu, "\ufffd").replaceAll("\u0000", "");
}

/** The same for every text of a value, its lists and its objects; anything else stays. */
export function storable<T>(value: T): T {
  if (typeof value === "string") return storableText(value) as T;
  if (Array.isArray(value)) return value.map((item) => storable<unknown>(item)) as T;
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype)
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, storable(item)]),
    ) as T;
  return value;
}
