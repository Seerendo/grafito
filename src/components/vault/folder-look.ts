import { t } from "@/app/i18n";
import type { MenuItem } from "@/components/ui/MenuItems";
import { FOLDER_COLORS, type FolderColor } from "@/domain/vault/folder-colors";

/** How each colour is drawn: the folder, its name in a window or the taskbar, and its dot. */
const LOOK: Record<FolderColor, { name: string; icon: string; tint: string; dot: string }> = {
  "": {
    name: "Ámbar",
    icon: "fill-amber-400/90 text-amber-500",
    tint: "text-accent",
    dot: "bg-amber-400",
  },
  red: {
    name: "Rojo",
    icon: "fill-red-400/90 text-red-500",
    tint: "text-red-400",
    dot: "bg-red-400",
  },
  pink: {
    name: "Rosa",
    icon: "fill-pink-400/90 text-pink-500",
    tint: "text-pink-400",
    dot: "bg-pink-400",
  },
  violet: {
    name: "Violeta",
    icon: "fill-violet-400/90 text-violet-500",
    tint: "text-violet-400",
    dot: "bg-violet-400",
  },
  blue: {
    name: "Azul",
    icon: "fill-sky-400/90 text-sky-500",
    tint: "text-sky-400",
    dot: "bg-sky-400",
  },
  teal: {
    name: "Turquesa",
    icon: "fill-teal-400/90 text-teal-500",
    tint: "text-teal-400",
    dot: "bg-teal-400",
  },
  green: {
    name: "Verde",
    icon: "fill-green-500/90 text-green-600",
    tint: "text-green-500",
    dot: "bg-green-500",
  },
  gray: {
    name: "Gris",
    icon: "fill-slate-400/90 text-slate-500",
    tint: "text-slate-400",
    dot: "bg-slate-400",
  },
};

export const folderLook = (color: FolderColor | undefined) => LOOK[color ?? ""];

/** The colours as dots, in one row of a menu. `now` is the one it has, if all have the same. */
export function folderColorItem(
  now: FolderColor | null,
  choose: (color: FolderColor) => void,
): MenuItem {
  return {
    label: t("Color"),
    dots: FOLDER_COLORS.map((color) => ({
      label: t(LOOK[color].name),
      className: LOOK[color].dot,
      checked: color === now,
      onClick: () => choose(color),
    })),
  };
}
