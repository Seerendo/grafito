import { useRef, useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { failed, type Failure } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { planChange } from "@/server/planning.functions";
import type { NewLink, PlanItemAsk, PlanPreview } from "@/server/projects/planning";
import { Preview } from "./Preview";

export type Ask = {
  projectId: string;
  items?: PlanItemAsk[];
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
  /** The same, but it ends when the question is answered too: whether it was written. */
  settle: (ask: Ask) => Promise<Failure | boolean>;
  busy: boolean;
  element: ReactNode;
} {
  const [asked, setAsked] = useState<{ ask: Ask; preview: PlanPreview } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** Who waits for the question to be answered. */
  const waits = useRef<((written: boolean) => void) | null>(null);
  const answered = (written: boolean) => {
    waits.current?.(written);
    waits.current = null;
  };
  /** Closed while it was being accepted: what comes back does not open it again. */
  const turn = useRef(0);
  const open = useRef(false);
  const send = async (ask: Ask, accept: string | null) => {
    const mine = (turn.current += 1);
    setBusy(true);
    const answer = await planChange({ data: { ...ask, accept } }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return failed(answer);
    if (answer.state === "preview") {
      if (mine === turn.current) setAsked({ ask, preview: answer.preview });
      open.current = mine === turn.current;
    } else {
      setAsked(null);
      open.current = false;
      answered(true);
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
  const settle = async (ask: Ask) => {
    const failure = await change(ask);
    if (failure) return failure;
    if (!open.current) return true;
    return new Promise<boolean>((resolve) => (waits.current = resolve));
  };
  const accept = async () => {
    if (!asked) return;
    setError("");
    const failure = await send(asked.ask, asked.preview.fingerprint);
    if (failure) setError(failure.error);
  };
  return {
    change,
    settle,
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
          open.current = false;
          answered(false);
        }}
      />
    ) : null,
  };
}
