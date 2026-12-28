import { useDesktopWindows } from "@/app/desktop-windows";
import type { PackageFile } from "@/server/projects/files";
import type { ReadPackage } from "@/server/projects/package-parts";

/** The files and documents of a package, where they are shown. */

/** A picture is shown small; a bigger one, or an SVG, only by its name. */
const PICTURE = /^image\/(?!svg)/i;
const MAX_PICTURE = 8 * 1024 * 1024;
export const isPicture = (file: Pick<PackageFile, "mime" | "size">) =>
  PICTURE.test(file.mime) && file.size <= MAX_PICTURE;
export const fileLink = (file: Pick<PackageFile, "id">, pass: string) =>
  `/api/projects/files/${encodeURIComponent(file.id)}?t=${encodeURIComponent(pass)}`;

/** A document that is cited, in its own window. */
export function openItem(view: NonNullable<ReadPackage["documents"][number]["view"]>): void {
  if (view.view) useDesktopWindows.getState().open(view.view);
  else if (view.href) window.open(view.href, "_blank", "noopener");
}
