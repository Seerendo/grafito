import { createContext, useContext } from "react";

export type Visibility = "private" | "shared" | "public";

/** What is shared or public, by id; components/vault/visibility.tsx provides it. */
export const VisibilityContext = createContext<ReadonlyMap<string, "shared" | "public">>(new Map());

export function useVisibility(id: string): Visibility {
  return useContext(VisibilityContext).get(id) ?? "private";
}
