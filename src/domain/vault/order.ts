/** Where something that is moved lands: before or after another of its list. */
export type Place = { id: string; after: boolean };

/** The list with one of its things moved; the same list when nothing changes. */
export function placed<T extends { id: string }>(list: T[], id: string, place: Place): T[] {
  const item = list.find((one) => one.id === id);
  if (!item || id === place.id) return list;
  const rest = list.filter((one) => one !== item);
  const at = rest.findIndex((one) => one.id === place.id);
  if (at < 0) return list;
  rest.splice(at + (place.after ? 1 : 0), 0, item);
  return rest.every((one, index) => one === list[index]) ? list : rest;
}
