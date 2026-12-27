import type { BatchOp } from "@grafenodb/client";
import { namespacePrefix } from "./grafeno.ts";
import { nodeId } from "./model.ts";

/**
 * How the projects are laid out in Grafeno, in a namespace of their own. A node is only what it is
 * and its id: no title nor name is copied. Every edge goes out of what owns it (a package, a
 * project or a team), so that writing one of them again touches nothing of the others.
 */

/** Those of the vaults are the prefix and an id, which never starts with a dot. */
export const workNamespace = () => `${namespacePrefix()}.projects`;

export const WORK_NODES = [
  "project",
  "package",
  "person",
  "team",
  "org",
  "version",
  "repository",
  "document",
] as const;
export type WorkNode = (typeof WORK_NODES)[number];
const LABEL: Record<WorkNode, string> = {
  project: "Project",
  package: "WorkPackage",
  person: "Person",
  team: "Team",
  org: "Organization",
  version: "Version",
  repository: "Repository",
  document: "Document",
};
const KIND = new Map(WORK_NODES.map((kind) => [LABEL[kind], kind]));

export const workNode = (kind: WorkNode, id: string) => nodeId(`work:${kind}:${id}`);

export type WorkEdge = { label: string; to: WorkNode; id: string };
/** One package, project or team, with all that goes out of it. */
export type WorkFacts = {
  kind: "package" | "project" | "team";
  id: string;
  /** Said in its edges: what is closed is not followed unless it is asked for. */
  open: boolean;
  edges: WorkEdge[];
};

const upsert = (kind: WorkNode, id: string): BatchOp => ({
  op: "upsert_node",
  node: { id: workNode(kind, id), labels: [LABEL[kind]], props: { gid: id } },
});

/** Its node and all its edges, in place of those there were. */
export function workOps({ kind, id, open, edges }: WorkFacts): BatchOp[] {
  const from = workNode(kind, id);
  return [
    upsert(kind, id),
    { op: "delete_edges_from", from },
    ...edges.flatMap((edge): BatchOp[] => [
      upsert(edge.to, edge.id),
      {
        op: "create_edge",
        edge: { from, label: edge.label, to: workNode(edge.to, edge.id), props: { open } },
      },
    ]),
  ];
}

/** It is no longer there: its node, and with it every edge that reached it. */
export const goneOps = (kind: WorkFacts["kind"], id: string): BatchOp[] => [
  upsert(kind, id),
  { op: "delete_node", id: workNode(kind, id) },
];

export type ReadNode = { kind: WorkNode; id: string };
export type ReadEdge = { from: string; to: string; label: string; open: boolean };
type Engine = {
  subgraph(
    seeds: string[],
    options?: { depth?: number; direction?: "in" | "out" | "both" },
  ): Promise<{
    nodes: { id: string; labels: string[]; props: Record<string, unknown> }[];
    edges: { from: string; to: string; label: string; props: Record<string, unknown> }[];
  }>;
};

export const keyOf = (node: ReadNode) => `${node.kind}:${node.id}`;

/** What is one step away from some of them, by its kind and id. What was never copied is not there. */
export async function readAround(
  engine: Engine,
  from: readonly ReadNode[],
): Promise<{ nodes: Map<string, ReadNode>; edges: ReadEdge[] }> {
  const nodes = new Map<string, ReadNode>();
  const edges: ReadEdge[] = [];
  const names = new Map<string, string>();
  const found = await engine.subgraph(
    from.map((one) => workNode(one.kind, one.id)),
    { depth: 1, direction: "both" },
  );
  for (const node of found.nodes) {
    const kind = node.labels.map((label) => KIND.get(label)).find(Boolean);
    if (!kind || typeof node.props.gid !== "string") continue;
    const one = { kind, id: node.props.gid };
    names.set(node.id, keyOf(one));
    nodes.set(keyOf(one), one);
  }
  for (const edge of found.edges) {
    const [a, b] = [names.get(edge.from), names.get(edge.to)];
    if (a && b) edges.push({ from: a, to: b, label: edge.label, open: edge.props.open !== false });
  }
  return { nodes, edges };
}

/** How many edges of each kind there should be, or are. */
export const EDGE_COUNT = `MATCH ()-[r]->() RETURN type(r) AS label, count(r) AS n`;
