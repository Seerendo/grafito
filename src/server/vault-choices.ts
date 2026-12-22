import type { Sql } from "@/lib/db";
import { vaultSnapshot } from "@/server/mcp/corpus";
import { sharedWith } from "@/server/share";
import { listDocs } from "@/server/vault";

/** What a person can pick from Grafito: their Carpeta Personal and what is shared with them. */

export type PickerDoc = {
  id: string;
  /** null for the person's own vault. */
  shareId: string | null;
  portfolioId: string | null;
  title: string;
  kind: "markdown" | "file";
  fileName: string | null;
};

export type PickerFolder = {
  id: string;
  shareId: string | null;
  parentId: string | null;
  name: string;
};

export type PickerPlace = {
  shareId: string | null;
  label: string;
  /** Whose it is: the person's, of a workspace of their organization, or of somebody else. */
  from: "own" | "org" | "shared";
};

export type VaultChoices = { places: PickerPlace[]; folders: PickerFolder[]; docs: PickerDoc[] };

/** Folders and documents to pick from; with a query, the matching documents only. */
export async function vaultChoices(sql: Sql, userId: string, query: string): Promise<VaultChoices> {
  const view = await vaultSnapshot(sql, userId);
  const shares = await sharedWith(sql, userId);
  const labels = new Map(
    shares.map((share) => [
      share.id,
      // The owner of a workspace is an account of nobody.
      share.workspace ? share.title : `${share.title} · ${share.ownerName}`,
    ]),
  );
  const places: PickerPlace[] = [{ shareId: null, label: "Carpeta Personal", from: "own" }];
  for (const share of shares)
    if (
      view.docs.some((doc) => doc.shareId === share.id) ||
      view.folders.some((f) => f.shareId === share.id)
    )
      places.push({
        shareId: share.id,
        label: labels.get(share.id) ?? share.title,
        from: share.workspace ? "org" : "shared",
      });
  const pick = (doc: {
    id: string;
    shareId: string | null;
    portfolioId: string | null;
    title: string;
    kind: "markdown" | "file";
    fileName: string | null;
  }): PickerDoc => ({
    id: doc.id,
    shareId: doc.shareId,
    portfolioId: doc.portfolioId,
    title: doc.title,
    kind: doc.kind,
    fileName: doc.fileName,
  });
  const term = query.trim().toLowerCase();
  let docs: PickerDoc[];
  if (term) {
    // Own documents beyond the snapshot's limit are found by the vault's own search. Its index
    // takes a moment with what was just written, so the snapshot's titles are looked at too.
    const own = await listDocs(sql, userId, { query: term, limit: 100 });
    const found = new Set(own.map((doc) => doc.id));
    docs = [
      ...own.map((doc) => pick({ ...doc, shareId: null, fileName: doc.fileName ?? null })),
      ...view.docs
        .filter((doc) => doc.shareId || !found.has(doc.id))
        .filter((doc) => doc.title.toLowerCase().includes(term))
        .map(pick),
    ].slice(0, 200);
  } else docs = view.docs.map(pick);
  return {
    places,
    folders: view.folders
      .filter((folder): folder is typeof folder & { id: string } => folder.id !== null)
      .map((folder) => ({
        id: folder.id,
        shareId: folder.shareId,
        parentId: folder.parentId,
        name: folder.name,
      })),
    docs,
  };
}
