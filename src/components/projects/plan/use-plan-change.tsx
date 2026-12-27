import { useRef, useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { failed, type Failure } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { planChange } from "@/server/planning.functions";
import type { PackagePatch } from "@/server/projects/packages";
import type { NewLink, PlanPreview } from "@/server/projects/planning";
import { Preview } from "./Preview";

type Ask = {
  projectId: string;
  items?: { id: string; version: number; patch: PackagePatch }[];
  link?: NewLink[];
  unlink?: string[];
  from?: string;
  replan?: boolean;
  free?: boolean;
};

/**
 * Change the plan of a project. When it moves others, what would move is shown before anything is
 * written; `element` is that question, to be drawn by whoever uses it. Answers what went wrong.
 */
export function usePlanChange(onDone: () => void): {
  change: (ask: Ask) => Promise<Failure | null>;
  busy: boolean;
  element: ReactNode;
} {
  const [asked, setAsked] = useState<{ ask: Ask; preview: PlanPreview } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** Closed while it was being accepted: what comes back does not open it again. */
  const turn = useRef(0);
  const send = async (ask: Ask, accept: string | null) => {
    const mine = (turn.current += 1);
    setBusy(true);
    const answer = await planChange({ data: { ...ask, accept } }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return failed(answer);
    if (answer.state === "preview") {
      if (mine === turn.current) setAsked({ ask, preview: answer.preview });
    } else {
      setAsked(null);
      const { length } = answer.moved;
      if (length)
        toast(
          length === 1 ? t("Se movió 1 paquete") : t("Se movieron {0} paquetes", { 0: length }),
        );
      onDone();
    }
    return null;
  };
  const change = (ask: Ask) => {
    setError("");
    return send(ask, null);
  };
  const accept = async () => {
    if (!asked) return;
    setError("");
    const failure = await send(asked.ask, asked.preview.fingerprint);
    if (failure) setError(failure.error);
  };
  return {
    change,
    busy,
    element: asked ? (
      <Preview
        preview={asked.preview}
        busy={busy}
        error={error}
        onAccept={() => void accept()}
        onClose={() => {
          turn.current += 1;
          setAsked(null);
        }}
      />
    ) : null,
  };
}
