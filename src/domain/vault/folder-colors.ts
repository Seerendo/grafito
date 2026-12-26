/** Colours a folder may have; "" is the one every folder starts with. */
export const FOLDER_COLORS = [
  "",
  "red",
  "pink",
  "violet",
  "blue",
  "teal",
  "green",
  "gray",
] as const;
export type FolderColor = (typeof FOLDER_COLORS)[number];

/** A colour as it is stored; one this version does not know is the first. */
export function folderColor(value: unknown): FolderColor {
  return FOLDER_COLORS.find((color) => color === value) ?? "";
}
