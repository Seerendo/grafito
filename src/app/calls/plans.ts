import { useCallback, useEffect, useState } from "react";
import { useDesktopWindows } from "@/app/desktop-windows";
import { intl, t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { useWindowRefresh } from "@/app/window-context";
import type { PlannedCall } from "@/domain/call-plans";
import type { CallsPlace } from "@/domain/vault/windows";
import { planDo, planEnter, plansList } from "@/server/calls.functions";

/** The video calls for a day and an hour, wherever they are shown: calls, calendar and projects. */

const CHANGED = "grafito:plans-changed";
/** Whoever shows them reads them again. */
export const plansChanged = () => window.dispatchEvent(new Event(CHANGED));
export function onPlansChanged(run: () => void): () => void {
  window.addEventListener(CHANGED, run);
  return () => window.removeEventListener(CHANGED, run);
}

/** The window of the calls, at one of them. */
export function showCalls(place: CallsPlace): void {
  const view = { kind: "calls" as const, ...place };
  const windows = useDesktopWindows.getState();
  windows.setView(windows.open(view), view);
}

export async function enterPlan(plan: Pick<PlannedCall, "id">): Promise<void> {
  const answer = await planEnter({ data: { id: plan.id } }).catch(() => null);
  if (answer?.ok) showCalls({ call: answer.callId });
  else toast(t(answer?.error ?? "No se pudo completar."), "danger");
  plansChanged();
}

export async function doPlan(id: string, what: "yes" | "no" | "cancel"): Promise<boolean> {
  const answer = await planDo({ data: { id, what } }).catch(() => null);
  if (!answer?.ok) toast(t(answer?.error ?? "No se pudo completar."), "danger");
  plansChanged();
  return answer?.ok ?? false;
}

const LOOK_MS = 60_000;

/** Those to come, or those that were, of the person, a project or a package. */
export function usePlans(asked: { projectId?: string; packageId?: string; past?: boolean }) {
  const { projectId, packageId, past } = asked;
  const [plans, setPlans] = useState<PlannedCall[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const answer = await plansList({ data: { projectId, packageId, past } }).catch(() => null);
    if (answer?.ok) setPlans(answer.plans);
    setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
  }, [projectId, packageId, past]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, LOOK_MS);
    const stop = onPlansChanged(() => void load());
    return () => {
      clearInterval(timer);
      stop();
    };
  }, [load]);
  useWindowRefresh(() => void load());
  return { plans, error };
}

/** «mar, 5 ene 2027, 10:00 – 10:30»; when it ends another day, that is said too. */
export function planWhen({ start, end }: Pick<PlannedCall, "start" | "end">): string {
  const hour = { hour: "2-digit", minute: "2-digit" } as const;
  const day = { weekday: "short", day: "numeric", month: "short", year: "numeric" } as const;
  const same = new Date(start).toDateString() === new Date(end).toDateString();
  const last = new Date(end).toLocaleString(intl(), same ? hour : { ...day, ...hour });
  return `${new Date(start).toLocaleString(intl(), { ...day, ...hour })} – ${last}`;
}
