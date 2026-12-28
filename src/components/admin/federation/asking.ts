import { useEffect, useState } from "react";
import type { Capability } from "@/domain/federation/capabilities";
import type { OutputOf, QueryName } from "@/domain/federation/operations";
import { askNode } from "@/server/federation.functions";

/** The answer of a node, asked when it is shown and again with `again`. Nothing is kept. */
export function useAsk<N extends QueryName>(
  id: string,
  operation: N,
  input: Record<string, unknown>,
) {
  const [state, setState] = useState<{ data?: OutputOf<N>; at?: number; error?: string }>({});
  const [turn, setTurn] = useState(0);
  const text = JSON.stringify(input);
  useEffect(() => {
    let left = false;
    setState((before) => ({ ...before, error: undefined }));
    askNode({ data: { id, operation, input: JSON.parse(text) as Record<string, unknown> } }).then(
      (answer) => {
        if (left) return;
        if (answer.ok) setState({ data: answer.data as OutputOf<N>, at: answer.at });
        else setState({ error: answer.error });
      },
      () => left || setState({ error: "La instancia no respondió. Vuelve a intentarlo." }),
    );
    return () => {
      left = true;
    };
  }, [id, operation, text, turn]);
  return { ...state, again: () => setTurn((value) => value + 1) };
}

/** The queries that answer with a list of rows. */
export type ListName = Exclude<QueryName, "projects.figures">;

/** What a node can be asked for on screen (Remote.tsx). */
export type Tab = { name: ListName; label: string; read: Capability; search: boolean };

export const TABS: Tab[] = [
  { name: "users.list", label: "Usuarios", read: "federation.users.read", search: true },
  { name: "roles.list", label: "Roles", read: "federation.roles.read", search: false },
  {
    name: "organizations.list",
    label: "Organizaciones",
    read: "federation.organizations.read",
    search: true,
  },
  {
    name: "workspaces.list",
    label: "Espacios de trabajo",
    read: "federation.workspaces.read",
    search: true,
  },
  { name: "projects.list", label: "Proyectos", read: "federation.projects.read", search: true },
  { name: "audit.list", label: "Auditoría", read: "federation.audit.read", search: false },
];

export const canAsk = (askable: readonly Capability[]) =>
  TABS.some((tab) => askable.includes(tab.read));
