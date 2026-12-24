import { useMemo } from "react";
import { openFolderWindow } from "@/app/desktop-windows";
import { t } from "@/app/i18n";
import { useSharedView } from "@/app/shared-view";
import { useVault } from "@/app/vault/store";
import { isTableName, type VaultRef } from "@/domain/vault/table";

export type Target = {
  id: string;
  title: string;
  kind: "document" | "portfolio";
  file: boolean;
  table: boolean;
  place: string;
  /** Whose it is, when it is of another vault. */
  ownerId?: string;
};

/** Available link targets and navigation for the personal or shared vault. */
export function useTargets(
  shareId: string | undefined,
  selfId: string,
  onOpenNote?: (id: string) => void,
) {
  const documents = useVault((state) => state.documents);
  const portfolios = useVault((state) => state.portfolios);
  const tree = useSharedView((state) =>
    shareId && state.tree?.share.id === shareId ? state.tree : null,
  );
  const targets = useMemo<Target[]>(() => {
    const folderName = (list: { id: string; name: string }[], id: string | null) =>
      list.find((item) => item.id === id)?.name ?? "";
    if (shareId) {
      if (!tree) return [];
      return [
        ...tree.portfolios.map((portfolio) => ({
          id: portfolio.id,
          title: portfolio.name,
          kind: "portfolio" as const,
          file: false,
          table: false,
          place: folderName(tree.portfolios, portfolio.parentId),
        })),
        ...tree.documents
          .filter((document) => document.id !== selfId)
          .map((document) => ({
            id: document.id,
            title: document.title,
            kind: "document" as const,
            file: document.kind === "file",
            table: isTableName(document.file?.name ?? ""),
            place: folderName(tree.portfolios, document.portfolioId),
          })),
      ];
    }
    return [
      ...portfolios.map((portfolio) => ({
        id: portfolio.id,
        title: portfolio.name,
        kind: "portfolio" as const,
        file: false,
        table: false,
        place: folderName(portfolios, portfolio.parentId),
      })),
      ...documents
        .filter((document) => document.id !== selfId)
        .map((document) => ({
          id: document.id,
          title: document.title,
          kind: "document" as const,
          file: document.kind === "file",
          table: isTableName(document.file?.name ?? ""),
          place: folderName(portfolios, document.portfolioId) || t("Carpeta Personal"),
        })),
    ];
  }, [shareId, tree, documents, portfolios, selfId]);
  const byKey = useMemo(
    () => new Map(targets.map((target) => [`${target.kind}:${target.id}`, target])),
    [targets],
  );
  const title = (ref: VaultRef) => byKey.get(`${ref.kind}:${ref.id}`)?.title ?? t("(ya no está)");
  const open = (ref: VaultRef) => {
    if (shareId) {
      if (!tree) return;
      if (ref.kind === "portfolio") useSharedView.getState().openSharedPortfolio(tree, ref.id);
      else useSharedView.getState().openShared(tree, ref.id);
      return;
    }
    if (ref.kind === "portfolio") openFolderWindow(ref.id);
    else if (onOpenNote) onOpenNote(ref.id);
    else useVault.getState().setActive(ref.id);
  };
  return { targets, title, open, byKey };
}
