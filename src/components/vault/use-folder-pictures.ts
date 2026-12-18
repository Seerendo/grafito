import { useMemo } from "react";
import { useDesktopView } from "@/app/desktop-view";
import { useDesktopWindows } from "@/app/desktop-windows";
import { intl } from "@/app/i18n";
import { useVault } from "@/app/vault/store";
import { useWindowInfo } from "@/app/window-context";
import { folderPictures } from "@/domain/vault/gallery";

/** The pictures beside the one shown, in order, and how to show another in its place. */
export type Pictures = { ids: string[]; show: (id: string) => void };

/** The pictures of an owned one's folder; the next one takes its place in the same window. */
export function useFolderPictures(docId: string): Pictures {
  const documents = useVault((state) => state.documents);
  const sort = useDesktopView((state) => state.sort);
  const windowId = useWindowInfo().id;
  return useMemo(
    () => ({
      ids: folderPictures(documents, docId, sort, intl()),
      show: (id) => {
        if (windowId)
          useDesktopWindows.getState().setView(windowId, { kind: "document", docId: id });
        useVault.getState().setActive(id);
      },
    }),
    [documents, docId, sort, windowId],
  );
}
