import { descendantIds } from "./vault/portfolios.ts";
import type { Portfolio } from "./vault/types.ts";

/**
 * Private visibility is implicit and unpersisted. shared is limited to selected users; public
 * allows anyone with the link.
 */
export type Visibility = "private" | "shared" | "public";
export type ShareKind = "document" | "portfolio";

export type ShareTarget = { kind: ShareKind; targetId: string };

/** Minimal document placement needed to determine share coverage. */
type Placed = { id: string; portfolioId: string | null };
type Tree = Pick<Portfolio, "id" | "parentId">;

/** Share coverage: one document, or a portfolio subtree and its documents. */
export function coveredBy(
  share: ShareTarget,
  portfolios: readonly Tree[],
  documents: readonly Placed[],
): { documentIds: Set<string>; portfolioIds: Set<string> } {
  if (share.kind === "document") {
    const exists = documents.some((document) => document.id === share.targetId);
    return { documentIds: new Set(exists ? [share.targetId] : []), portfolioIds: new Set() };
  }
  if (!portfolios.some((portfolio) => portfolio.id === share.targetId)) {
    return { documentIds: new Set(), portfolioIds: new Set() };
  }
  const portfolioIds = descendantIds(portfolios as Portfolio[], share.targetId);
  const documentIds = new Set(
    documents
      .filter((document) => document.portfolioId !== null && portfolioIds.has(document.portfolioId))
      .map((document) => document.id),
  );
  return { documentIds, portfolioIds };
}

/**
 * Whether a manual link targets content within this share. Check target kind so portfolio links
 * survive publication.
 */
export function linkKept(
  link: { targetId: string; target?: string },
  covered: { documentIds: ReadonlySet<string>; portfolioIds: ReadonlySet<string> },
): boolean {
  if (link.target === "portfolio") return covered.portfolioIds.has(link.targetId);
  return covered.documentIds.has(link.targetId);
}

/** Union of content covered by multiple shares. */
export function coveredByAll(
  shares: readonly ShareTarget[],
  portfolios: readonly Tree[],
  documents: readonly Placed[],
): { documentIds: Set<string>; portfolioIds: Set<string> } {
  const documentIds = new Set<string>();
  const portfolioIds = new Set<string>();
  for (const share of shares) {
    const covered = coveredBy(share, portfolios, documents);
    covered.documentIds.forEach((id) => documentIds.add(id));
    covered.portfolioIds.forEach((id) => portfolioIds.add(id));
  }
  return { documentIds, portfolioIds };
}

/** Document visibility, explicit or inherited from its portfolio. */
export function effectiveVisibility(
  documentId: string,
  shares: readonly (ShareTarget & { visibility: Exclude<Visibility, "private"> })[],
  portfolios: readonly Tree[],
  documents: readonly Placed[],
): Visibility {
  let result: Visibility = "private";
  for (const share of shares) {
    if (!coveredBy(share, portfolios, documents).documentIds.has(documentId)) continue;
    if (share.visibility === "public") return "public";
    result = "shared";
  }
  return result;
}

/**
 * What a public folder link shows once the items its owner took out of it are left out: an
 * excluded document, and an excluded folder with everything inside it.
 */
export function withoutExcluded(
  covered: { documentIds: ReadonlySet<string>; portfolioIds: ReadonlySet<string> },
  excluded: readonly ShareTarget[],
  portfolios: readonly Tree[],
  documents: readonly Placed[],
): { documentIds: Set<string>; portfolioIds: Set<string> } {
  if (excluded.length === 0)
    return {
      documentIds: new Set(covered.documentIds),
      portfolioIds: new Set(covered.portfolioIds),
    };
  const closedFolders = new Set<string>();
  for (const item of excluded)
    if (item.kind === "portfolio")
      descendantIds(portfolios as Portfolio[], item.targetId).forEach((id) =>
        closedFolders.add(id),
      );
  const closedDocs = new Set(
    excluded.filter((item) => item.kind === "document").map((item) => item.targetId),
  );
  const folderOf = new Map(documents.map((document) => [document.id, document.portfolioId]));
  return {
    portfolioIds: new Set([...covered.portfolioIds].filter((id) => !closedFolders.has(id))),
    documentIds: new Set(
      [...covered.documentIds].filter((id) => {
        if (closedDocs.has(id)) return false;
        const folder = folderOf.get(id);
        return !(folder && closedFolders.has(folder));
      }),
    ),
  };
}

/** Access levels in order; what an organization's administrator may give never passes the grant. */
export const ACCESS_RANK = { none: 0, read: 1, edit: 2, admin: 3 } as const;
export type MemberAccess = keyof typeof ACCESS_RANK;

/** The levels an organization's administrator may give of a grant of `granted`. */
export function givableAccess(granted: Exclude<MemberAccess, "none">): MemberAccess[] {
  return (Object.keys(ACCESS_RANK) as MemberAccess[]).filter(
    (level) => ACCESS_RANK[level] <= ACCESS_RANK[granted],
  );
}

/** What a person ends up with: their own, else the organization's default, else the grant; capped. */
export function memberLevel(
  granted: Exclude<MemberAccess, "none">,
  orgDefault: MemberAccess | null,
  own: MemberAccess | null,
): MemberAccess {
  const asked = own ?? orgDefault ?? granted;
  return ACCESS_RANK[asked] <= ACCESS_RANK[granted] ? asked : granted;
}
