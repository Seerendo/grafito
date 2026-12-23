import { subtreeIds } from "../hierarchy.ts";
import type { Document, Portfolio } from "./types";

export type PortfolioNode = {
  portfolio: Portfolio;
  children: PortfolioNode[];
  documents: Document[];
};

export function childPortfolios(portfolios: Portfolio[], parentId: string | null): Portfolio[] {
  return portfolios
    .filter((portfolio) => portfolio.parentId === parentId)
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}

export function buildForest(
  portfolios: Portfolio[],
  documents: Document[],
): {
  loose: Document[];
  roots: PortfolioNode[];
} {
  const byParent = new Map<string | null, Document[]>();
  for (const document of documents) {
    const key = document.portfolioId;
    const list = byParent.get(key) ?? [];
    list.push(document);
    byParent.set(key, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.title.localeCompare(b.title, "es"));
  }

  // Attach nodes in one pass instead of filtering all portfolios at every level.
  // Construction is iterative, so deeply nested imports do not exhaust the stack.
  const nodes = new Map<string, PortfolioNode>(
    portfolios.map((portfolio) => [
      portfolio.id,
      { portfolio, documents: byParent.get(portfolio.id) ?? [], children: [] },
    ]),
  );
  const roots: PortfolioNode[] = [];
  for (const node of nodes.values()) {
    if (node.portfolio.parentId === null) roots.push(node);
    else nodes.get(node.portfolio.parentId)?.children.push(node);
  }
  const byName = (a: PortfolioNode, b: PortfolioNode) =>
    a.portfolio.name.localeCompare(b.portfolio.name, "es");
  roots.sort(byName);
  for (const node of nodes.values()) node.children.sort(byName);
  return { loose: byParent.get(null) ?? [], roots };
}

export function descendantIds(
  portfolios: readonly Pick<Portfolio, "id" | "parentId">[],
  id: string,
): Set<string> {
  return subtreeIds(portfolios, id);
}

/**
 * Deleting a portfolio deletes everything below it: its portfolios and their documents, even
 * when the deletion came from elsewhere (another tab, an agent) and named only the top one. What
 * is in `unsent` was written here and is nowhere else: it goes up to the first portfolio that
 * stays, or to the top.
 */
export function cascadeDeletes<
  P extends Pick<Portfolio, "id" | "parentId">,
  D extends { id: string; portfolioId: string | null },
>(
  portfolios: readonly P[],
  documents: readonly D[],
  gone: { portfolios: Iterable<string>; documents?: Iterable<string> },
  unsent: { portfolios: ReadonlySet<string>; documents: ReadonlySet<string> } = {
    portfolios: new Set(),
    documents: new Set(),
  },
): { portfolios: P[]; documents: D[] } {
  // Without the new portfolios, what hangs from them is not reached.
  const known = portfolios.filter((portfolio) => !unsent.portfolios.has(portfolio.id));
  const goneFolders = new Set<string>();
  for (const id of gone.portfolios)
    for (const below of subtreeIds(known, id)) goneFolders.add(below);
  const goneDocs = new Set(gone.documents ?? []);
  const parents = new Map(portfolios.map((portfolio) => [portfolio.id, portfolio.parentId]));
  const staying = (id: string | null) => {
    const seen = new Set<string>();
    while (id && goneFolders.has(id)) {
      if (seen.has(id)) return null;
      seen.add(id);
      id = parents.get(id) ?? null;
    }
    return id;
  };
  return {
    portfolios: portfolios
      .filter((portfolio) => !goneFolders.has(portfolio.id))
      .map((portfolio) =>
        portfolio.parentId && goneFolders.has(portfolio.parentId)
          ? { ...portfolio, parentId: staying(portfolio.parentId) }
          : portfolio,
      ),
    documents: documents.flatMap((document) => {
      if (goneDocs.has(document.id)) return [];
      if (!document.portfolioId || !goneFolders.has(document.portfolioId)) return [document];
      return unsent.documents.has(document.id)
        ? [{ ...document, portfolioId: staying(document.portfolioId) }]
        : [];
    }),
  };
}

/**
 * Moves that would leave a portfolio inside itself, undone: two browsers can each move one of two
 * portfolios into the other, and neither would be reached from the top again. `stored` is what
 * there is, `incoming` what arrives; one that closes a circle stays where it was.
 */
export function withoutCircles<P extends Pick<Portfolio, "id" | "parentId">>(
  stored: readonly Pick<Portfolio, "id" | "parentId">[],
  incoming: readonly P[],
): P[] {
  const before = new Map(stored.map((portfolio) => [portfolio.id, portfolio.parentId]));
  // Judged with all of them in place: a swap goes through an order that looks like a circle.
  const parents = new Map(before);
  for (const portfolio of incoming) parents.set(portfolio.id, portfolio.parentId);
  const circles = (id: string) => {
    const seen = new Set<string>();
    for (let at = parents.get(id) ?? null; at && !seen.has(at); at = parents.get(at) ?? null) {
      if (at === id) return true;
      seen.add(at);
    }
    return false;
  };
  return incoming.map((portfolio) => {
    if (!circles(portfolio.id)) return portfolio;
    parents.set(portfolio.id, before.get(portfolio.id) ?? null);
    if (circles(portfolio.id)) parents.set(portfolio.id, null);
    return { ...portfolio, parentId: parents.get(portfolio.id) ?? null };
  });
}

/** Documents whose portfolio still exists (or that sit at the root): what lists may show. */
export function liveDocuments<D extends { portfolioId: string | null }>(
  documents: readonly D[],
  portfolios: readonly Pick<Portfolio, "id">[],
): D[] {
  const present = new Set(portfolios.map((portfolio) => portfolio.id));
  return documents.filter((document) => !document.portfolioId || present.has(document.portfolioId));
}
