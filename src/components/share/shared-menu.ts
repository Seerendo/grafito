import { t } from "@/app/i18n";
import { downloadShared } from "@/app/export";
import { can } from "@/app/permissions";
import { PERMISSION } from "@/domain/permissions";
import { folderColorItem } from "@/components/vault/folder-look";
import {
  colorShared,
  deleteFromShared,
  newSharedNote,
  newSharedApp,
  newSharedTable,
  pickAndUpload,
  report,
} from "@/app/shared-actions";
import { useVault } from "@/app/vault/store";
import type { MenuItem } from "@/components/ui/MenuItems";
import type { SharedTree } from "@/server/share";
import {
  canEditSharedDocument,
  canEditSharedPortfolio,
  canManageSharedSpace,
  childrenOf,
  rootParent,
} from "./shared-tree";
import { canIn } from "@/app/places";

/** "Espacio y permisos" of a document: only for whoever runs the workspace it is in. */
export function documentPermissions(tree: SharedTree, docId: string): MenuItem[] {
  if (!tree.share.workspace || !canManageSharedSpace(tree)) return [];
  return [
    {
      label: t("Espacio y permisos…"),
      onClick: () =>
        useVault.getState().setDialog({ type: "document-access", docId, shareId: tree.share.id }),
    },
    shareItem(tree, "document", docId),
  ];
}

/**
 * "Compartir…" an item of a workspace, for whoever runs it: with people, other organizations
 * or by a public link, as the workspace.
 */
function shareItem(tree: SharedTree, kind: "document" | "portfolio", id: string): MenuItem {
  const name =
    kind === "document"
      ? tree.documents.find((document) => document.id === id)?.title
      : tree.portfolios.find((portfolio) => portfolio.id === id)?.name;
  return {
    label: t("Compartir…"),
    onClick: () =>
      useVault
        .getState()
        .setDialog({ type: "share", kind, id, shareId: tree.share.id, name: name ?? "" }),
  };
}

/** «Descargar» for what was chosen of a share, when something of it may be downloaded. */
export function sharedDownload(
  tree: SharedTree,
  chosen: { portfolios: string[]; documents: string[] },
  mayExport: boolean,
): MenuItem[] {
  const byId = new Map(tree.portfolios.map((portfolio) => [portfolio.id, portfolio]));
  const folders = new Set(chosen.portfolios);
  const inside = (from: string | null) => {
    const seen = new Set<string>();
    for (let at = from; at && !seen.has(at); at = byId.get(at)?.parentId ?? null) {
      if (folders.has(at)) return true;
      seen.add(at);
    }
    return false;
  };
  const documents = new Set(chosen.documents);
  const some = tree.documents.some(
    (document) =>
      (document.kind === "file" ? document.file?.downloadUrl : mayExport && !document.kept) &&
      (documents.has(document.id) || inside(document.portfolioId)),
  );
  if (!some) return [];
  return [
    {
      label: folders.size || documents.size > 1 ? t("Descargar (.zip)") : t("Descargar"),
      onClick: () => void downloadShared(tree.share.id, chosen),
    },
  ];
}

/**
 * The right-click menu of a shared folder or of one of its items: whoever may edit adds to it and
 * deletes from it, and everyone sees its properties. What is deleted goes to the owner's trash, or to the workspace's.
 */
export function sharedMenu(
  tree: SharedTree,
  target: { kind: "portfolio" | "doc"; id: string | null },
  /** Something was added, deleted or created. */
  onChange: () => void,
  /** Whether the person's role lets them save notes. */
  mayExport: boolean,
): MenuItem[] {
  const shareId = tree.share.id;
  const done = (error: string | null) => {
    if (error) report(error);
    onChange();
  };
  const dialog = useVault.getState().setDialog;
  const properties = (kind: "document" | "portfolio", id: string): MenuItem => ({
    label: t("Propiedades"),
    onClick: () => dialog({ type: "properties", kind, id, shareId }),
  });
  if (target.kind === "doc") {
    const docId = target.id;
    const document = tree.documents.find((item) => item.id === docId);
    if (!docId) return [];
    return [
      ...sharedDownload(tree, { portfolios: [], documents: [docId] }, mayExport),
      ...documentPermissions(tree, docId),
      properties("document", docId),
      ...(document && canEditSharedDocument(tree, document)
        ? [
            {
              label: t("Eliminar"),
              danger: true,
              onClick: () => void deleteFromShared(shareId, docId).then(done),
            },
          ]
        : []),
    ];
  }
  const here = target.id;
  const rootId = childrenOf(tree, rootParent(tree))[0]?.id ?? null;
  const writable = canEditSharedPortfolio(tree, here);
  const folder = here ?? (tree.share.kind === "portfolio" ? rootId : null);
  return [
    ...(writable
      ? [
          {
            label: t("Nuevo"),
            items: [
              {
                label: t("Nota"),
                onClick: () => void newSharedNote(shareId, here).then(done),
              },
              {
                label: t("Portafolio"),
                onClick: () => dialog({ type: "shared-portfolio", shareId, parentId: here }),
              },
              ...(canIn(PERMISSION.tablesUse, shareId)
                ? [
                    {
                      label: t("Tabla"),
                      onClick: () => void newSharedTable(shareId, here).then(done),
                    },
                  ]
                : []),
              ...(canIn(PERMISSION.appsUse, shareId)
                ? [
                    {
                      label: t("Aplicación"),
                      onClick: () => void newSharedApp(shareId, here).then(done),
                    },
                  ]
                : []),
            ],
          },
          { label: t("Subir archivo"), onClick: () => pickAndUpload(shareId, here) },
          { label: t("Subir carpeta"), onClick: () => pickAndUpload(shareId, here, true) },
        ]
      : []),
    ...(folder ? sharedDownload(tree, { portfolios: [folder], documents: [] }, mayExport) : []),
    ...(canManageSharedSpace(tree) && tree.share.kind === "portfolio" && here
      ? [
          {
            label: t("Espacio y permisos…"),
            onClick: () => dialog({ type: "space", portfolioId: here, shareId }),
          },
          ...(tree.share.workspace && here !== rootId ? [shareItem(tree, "portfolio", here)] : []),
        ]
      : []),
    ...(writable &&
    here &&
    here !== rootId &&
    tree.share.workspace &&
    can(PERMISSION.portfoliosManage)
      ? [
          folderColorItem(
            tree.portfolios.find((portfolio) => portfolio.id === here)?.color ?? "",
            (color) => void colorShared(shareId, here, color).then(done),
          ),
        ]
      : []),
    ...(writable && here && here !== rootId
      ? [
          {
            label: t("Eliminar"),
            danger: true,
            onClick: () =>
              dialog({
                type: "delete-portfolio",
                id: here,
                shareId,
                name: tree.portfolios.find((portfolio) => portfolio.id === here)?.name,
              }),
          },
        ]
      : []),
    ...(folder ? [properties("portfolio", folder)] : []),
  ];
}
