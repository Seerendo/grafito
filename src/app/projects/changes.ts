import { useCallback, useEffect, useState } from "react";
import { packageChanges } from "@/server/packages.functions";
import type { ProjectChange } from "@/server/projects/projects";

/** What happened in a package, the latest first, fifty at a time. */
export function useChanges(id: string, stamp: number) {
  const [changes, setChanges] = useState<ProjectChange[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(
    async (before?: number) => {
      const answer = await packageChanges({ data: { id, before } }).catch(() => null);
      setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
      if (!answer?.ok) return;
      setChanges((old) => (before && old ? [...old, ...answer.changes] : answer.changes));
      setMore(answer.more);
    },
    [id],
  );
  useEffect(() => void load(), [load, stamp]);
  return { changes, more, error, load };
}
