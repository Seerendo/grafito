import {
  Building2,
  CircleDot,
  FileText,
  FolderKanban,
  GitBranch,
  Tag,
  User,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { Around, AroundNode } from "@/domain/projects/around";

/** How each thing around is shown: its icon says what it is, and the colour helps. */
export const AROUND_LOOK: Record<
  AroundNode["kind"],
  { icon: LucideIcon; color: string; one: string; many: string }
> = {
  project: { icon: FolderKanban, color: "#d97706", one: "Proyecto", many: "Proyectos" },
  package: { icon: CircleDot, color: "#3b82f6", one: "Paquete", many: "Paquetes" },
  person: { icon: User, color: "#16a34a", one: "Persona", many: "Personas" },
  team: { icon: Users, color: "#8b5cf6", one: "Equipo", many: "Equipos" },
  org: { icon: Building2, color: "#64748b", one: "Organización", many: "Organizaciones" },
  version: { icon: Tag, color: "#0891b2", one: "Versión", many: "Versiones" },
  repository: { icon: GitBranch, color: "#475569", one: "Repositorio", many: "Repositorios" },
  document: { icon: FileText, color: "#db2777", one: "Documento", many: "Documentos" },
};

/** How an edge reads from the one it goes out of, and from the other end. */
export const EDGE_NAME: Record<string, [string, string]> = {
  belongs_to: ["En el proyecto", "Tiene dentro"],
  inside: ["Dentro de", "Tiene dentro"],
  assigned_to: ["Asignado a", "Tiene asignado"],
  responsible: ["Responsable", "Responde de"],
  collaborates: ["Colabora", "Colabora en"],
  reviews: ["Lo revisa", "Revisa"],
  approves: ["Lo aprueba", "Aprueba"],
  for_team: ["Del equipo", "Lleva"],
  targets: ["Para la versión", "Trae"],
  documented_by: ["Documentado en", "Documenta"],
  depends_on: ["Espera a", "Lo espera"],
  part_of: ["Dentro de", "Tiene dentro"],
  of_organization: ["De la organización", "Tiene"],
  led_by: ["Lo dirige", "Dirige"],
  has_member: ["Participa", "Participa en"],
  has_version: ["Versión", "Es del proyecto"],
  uses_repository: ["Repositorio", "Es del proyecto"],
  member: ["Tiene a", "Está en"],
  blocks: ["Bloquea a", "Lo bloquea"],
  relates: ["Se relaciona con", "Se relaciona con"],
  duplicates: ["Duplica a", "Duplicado por"],
  implements: ["Implementa", "Implementado por"],
  fixes: ["Corrige", "Corregido por"],
  verifies: ["Verifica", "Verificado por"],
  replaces: ["Sustituye a", "Sustituido por"],
  causes: ["Causa", "Causado por"],
  affects: ["Afecta a", "Afectado por"],
  requires: ["Requiere", "Requerido por"],
  delivers: ["Entrega", "Entregado por"],
};

export type Point = { x: number; y: number };

/**
 * A place for each one, the same every time: those next to each other are drawn together and the
 * rest apart. Those that had a place start from it, so that opening one does not shuffle the rest.
 */
export function placeAround(
  { nodes, edges }: Around,
  center: string,
  before: ReadonlyMap<string, Point> = new Map(),
): Map<string, Point> {
  const at = nodes.map((node, index) => {
    const old = before.get(node.key);
    if (old) return { ...old };
    const near = edges.find((edge) => edge.from === node.key || edge.to === node.key);
    const from = before.get(near ? (near.from === node.key ? near.to : near.from) : "");
    const turn = index * 2.399963;
    const far = node.key === center ? 0 : 60 + 14 * Math.sqrt(index);
    return { x: (from?.x ?? 0) + Math.cos(turn) * far, y: (from?.y ?? 0) + Math.sin(turn) * far };
  });
  const index = new Map(nodes.map((node, i) => [node.key, i]));
  const links = edges.flatMap(({ from, to }) => {
    const [a, b] = [index.get(from), index.get(to)];
    return a === undefined || b === undefined ? [] : [[a, b] as const];
  });
  const degree = nodes.map(() => 0);
  for (const [a, b] of links) {
    degree[a]! += 1;
    degree[b]! += 1;
  }
  const middle = index.get(center);
  // Few of them leave room for the name of what ties them.
  const apart = nodes.length <= 12 ? 170 : 90;
  const TURNS = 220;
  for (let turn = 0; turn < TURNS; turn += 1) {
    const heat = 14 * (1 - turn / TURNS) + 0.5;
    const push = at.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < at.length; i += 1)
      for (let j = i + 1; j < at.length; j += 1) {
        const x = at[i]!.x - at[j]!.x || 0.01 * (i - j);
        const y = at[i]!.y - at[j]!.y || 0.01;
        const force = 5200 / (x * x + y * y + 40);
        const far = Math.sqrt(x * x + y * y) + 0.01;
        push[i]!.x += (x / far) * force;
        push[i]!.y += (y / far) * force;
        push[j]!.x -= (x / far) * force;
        push[j]!.y -= (y / far) * force;
      }
    for (const [a, b] of links) {
      const x = at[b]!.x - at[a]!.x;
      const y = at[b]!.y - at[a]!.y;
      const far = Math.sqrt(x * x + y * y) + 0.01;
      const pull = ((far - apart) * 0.12) / Math.sqrt(Math.min(degree[a]!, degree[b]!) || 1);
      push[a]!.x += (x / far) * pull;
      push[a]!.y += (y / far) * pull;
      push[b]!.x -= (x / far) * pull;
      push[b]!.y -= (y / far) * pull;
    }
    at.forEach((point, i) => {
      if (i === middle) return;
      const { x, y } = push[i]!;
      const far = Math.sqrt(x * x + y * y) + 0.01;
      const step = Math.min(far, heat) / far;
      point.x += x * step - point.x * 0.004;
      point.y += y * step - point.y * 0.004;
    });
  }
  return new Map(nodes.map((node, i) => [node.key, at[i]!]));
}
