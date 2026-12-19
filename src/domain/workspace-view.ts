/**
 * What someone who does not run a workspace sees of it. A folder's access is its own; a
 * document's is its own when it has one, else its folder's. This is the rule of the SQL function
 * workspace_document_level (migration 0069) over what one person was given, for whole trees.
 */

export type FolderLevel = "read" | "edit";
/** "none" leaves them out of a document whose folder they see. */
export type OwnLevel = FolderLevel | "none";

export type WorkspaceGrants = {
  /** Folders they can read or edit. */
  folders: Readonly<Record<string, FolderLevel>>;
  /** Documents with an access of their own for them, whatever their folder says. */
  docs: Readonly<Record<string, OwnLevel>>;
};

type Placed = { id: string; portfolioId: string | null };

const has = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record, key);

/** What they have in a folder; null: they may walk through it, not see what is in it. */
export function folderLevel(grants: WorkspaceGrants, folderId: string | null): FolderLevel | null {
  return folderId !== null && has(grants.folders, folderId) ? grants.folders[folderId]! : null;
}

/** What they have in a document; null: for them it does not exist. */
export function documentLevel(grants: WorkspaceGrants, document: Placed): FolderLevel | null {
  if (has(grants.docs, document.id)) {
    const own = grants.docs[document.id]!;
    return own === "none" ? null : own;
  }
  return folderLevel(grants, document.portfolioId);
}

/**
 * The folders they can walk through: the root always, the ones given to them and, empty, those
 * on the way. A document given on its own does not show its folder.
 */
export function visibleFolders<P extends { id: string; parentId: string | null }>(
  rootId: string,
  portfolios: readonly P[],
  grants: WorkspaceGrants,
): Set<string> {
  const byId = new Map(portfolios.map((portfolio) => [portfolio.id, portfolio]));
  const visible = new Set<string>();
  if (byId.has(rootId)) visible.add(rootId);
  for (const id of Object.keys(grants.folders)) {
    let current: string | null = id;
    const seen = new Set<string>();
    while (current && byId.has(current) && !seen.has(current)) {
      seen.add(current);
      visible.add(current);
      current = byId.get(current)?.parentId ?? null;
    }
  }
  return visible;
}

/**
 * Where a document is shown: in its folder, or, when they do not see that folder, in the nearest
 * one above that they do see. Neither the hidden folder nor its name is told.
 */
export function shownIn<P extends { id: string; parentId: string | null }>(
  rootId: string,
  byId: ReadonlyMap<string, P>,
  visible: ReadonlySet<string>,
  portfolioId: string | null,
): string {
  const seen = new Set<string>();
  for (let at = portfolioId; at && !seen.has(at); at = byId.get(at)?.parentId ?? null) {
    if (visible.has(at)) return at;
    seen.add(at);
  }
  return rootId;
}

export function visibleWorkspace<
  P extends { id: string; parentId: string | null },
  D extends Placed,
>(
  rootId: string,
  portfolios: readonly P[],
  documents: readonly D[],
  grants: WorkspaceGrants,
): {
  portfolios: P[];
  documents: D[];
} {
  const visible = visibleFolders(rootId, portfolios, grants);
  const byId = new Map(portfolios.map((portfolio) => [portfolio.id, portfolio]));
  return {
    portfolios: portfolios.filter((portfolio) => visible.has(portfolio.id)),
    documents: documents.flatMap((document) => {
      if (!documentLevel(grants, document)) return [];
      const place = shownIn(rootId, byId, visible, document.portfolioId);
      return [place === document.portfolioId ? document : { ...document, portfolioId: place }];
    }),
  };
}
