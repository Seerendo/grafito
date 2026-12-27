import { useCallback, useEffect, useRef, useState } from "react";
import { failed, useWorkNews } from "@/app/projects/work";
import { planRead } from "@/server/planning.functions";
import type { ReadPlan } from "@/server/projects/planning";

/** The plan of a project, read again when somebody changes its work. */
export function usePlan(projectId: string): {
  plan: ReadPlan | null;
  error: string;
  load: () => Promise<ReadPlan | null>;
} {
  const [plan, setPlan] = useState<ReadPlan | null>(null);
  const [error, setError] = useState("");
  /** Only the answer to the last question counts. */
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = (turn.current += 1);
    const answer = await planRead({ data: { projectId } }).catch(() => null);
    const read = answer?.ok ? answer.plan : null;
    if (mine !== turn.current) return read;
    setPlan(read);
    setError(answer?.ok ? "" : failed(answer).error);
    return read;
  }, [projectId]);
  useEffect(() => void load(), [load]);
  useWorkNews(
    (event) => event.projectId === projectId,
    () => void load(),
  );
  return { plan, error, load };
}
