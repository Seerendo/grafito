import type { Document } from "./types";
import { connectionIndex, connectionsFor } from "./file-connections.ts";

type Entry = {
  kind: "created" | "version" | "parent" | "child" | "related";
  at: number;
  title: string;
  id?: string;
  author?: string;
};
export type Timeline = {
  versions: { createdAt: number; title: string; author: string }[];
  family: { parent: string; child: string; at: string }[];
  limited: boolean;
};

/** A linked item's last edit is contextual information, not a guessed link date. */
export function chronology(
  doc: Document,
  documents: Document[],
  history: Timeline,
  graph: boolean,
) {
  const events: Entry[] = [
    { kind: "created", at: doc.createdAt, title: doc.title, author: doc.createdBy },
  ];
  const index = graph ? connectionIndex(documents) : null;
  const ids = new Set(history.family.flatMap((f) => [f.parent, f.child]));
  const linked = index ? connectionsFor(index, doc.id, null, false) : [];
  for (const link of linked) ids.add(link.id);
  const related = new Map(documents.filter((d) => ids.has(d.id)).map((d) => [d.id, d]));
  for (const version of history.versions) {
    events.push({
      kind: "version",
      at: version.createdAt,
      title: version.title,
      author: version.author,
    });
  }
  for (const row of history.family) {
    const origin = row.child === doc.id;
    const other = related.get(origin ? row.parent : row.child);
    if (other)
      events.push({
        kind: origin ? "parent" : "child",
        id: other.id,
        at: Number(row.at),
        title: other.title,
      });
  }
  for (const link of linked) {
    const other = related.get(link.id);
    if (other)
      events.push({
        kind: "related",
        id: other.id,
        at: other.updatedAt,
        title: other.title,
        author: other.updatedBy,
      });
  }
  return events.sort((a, b) => b.at - a.at);
}
