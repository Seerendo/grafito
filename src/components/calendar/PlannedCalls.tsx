import { ExternalLink, FolderKanban, Users, Video, X } from "lucide-react";
import { ownColor } from "@/app/calendar/entry";
import type { usePlannedCalls } from "@/app/calendar/planned-calls";
import { enterPlan, planWhen, showCalls } from "@/app/calls/plans";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { Answers } from "@/components/calls/Plans";
import { CALLS_CALENDAR, planOpen, type PlannedCall } from "@/domain/call-plans";
import { Line, Popover, tool } from "./EventCard";

/** The planned video calls in the calendar: whether they are seen, and what one of them says. */

export function CallsCalendar({ shown, show }: ReturnType<typeof usePlannedCalls>) {
  if (shown === null) return null;
  return (
    <section data-ui="calls-calendar" className="flex flex-col gap-1">
      <h3 className="flex h-8 items-center pl-1.5 text-xs font-medium text-faint">
        {t("Videollamadas")}
      </h3>
      <label className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md py-1 pl-1.5 text-sm hover:bg-elevated">
        <input
          type="checkbox"
          checked={shown}
          onChange={(event) =>
            void show(event.target.checked).then((error) => {
              if (error) toast(t(error), "danger");
            })
          }
          className="size-4 shrink-0"
          style={{ accentColor: ownColor(CALLS_CALENDAR) }}
        />
        <span className="min-w-0 flex-1 truncate">{t("Mis videollamadas")}</span>
      </label>
    </section>
  );
}

export function PlanCard({
  plan,
  anchor,
  onClose,
}: {
  plan: PlannedCall;
  anchor: DOMRect;
  onClose: () => void;
}) {
  const button =
    "inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-elevated";
  return (
    <Popover anchor={anchor} label={plan.name} onClose={onClose}>
      <div data-ui="plan-card">
        <div className="flex justify-end px-2 pt-2">
          <button type="button" aria-label={t("Cerrar")} onClick={onClose} className={tool}>
            <X className="size-4" />
          </button>
        </div>
        <div className="flex flex-col gap-3 px-4 pt-1 pb-4">
          <div className="flex items-start gap-2.5">
            <span
              aria-hidden="true"
              className="mt-1.5 size-3.5 shrink-0 rounded"
              style={{ background: ownColor(CALLS_CALENDAR) }}
            />
            <div className="min-w-0 flex-1">
              <h3 className="text-lg leading-snug font-semibold break-words">{plan.name}</h3>
              <p className="text-muted first-letter:uppercase">{planWhen(plan)}</p>
            </div>
          </div>
          <Line icon={Users}>
            {[plan.host.name, ...plan.people.map((one) => one.name)].slice(0, 6).join(", ")}
            {plan.people.length > 5 ? "…" : ""}
          </Line>
          {plan.project || plan.packages.length ? (
            <Line icon={FolderKanban}>
              {[plan.project?.name, ...plan.packages.map((one) => one.ref)]
                .filter(Boolean)
                .join(" · ")}
            </Line>
          ) : null}
          {plan.description ? (
            <p className="line-clamp-4 text-sm whitespace-pre-wrap text-muted">
              {plan.description.replace(/\*\*|~~|`|^#+ |^> /gm, "")}
            </p>
          ) : null}
          <Answers plan={plan} />
          <div className="flex flex-wrap gap-2">
            {planOpen(plan, Date.now()) ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  void enterPlan(plan);
                }}
                className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg"
              >
                <Video className="size-4" />
                {t("Entrar")}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                onClose();
                showCalls({ plan: plan.id });
              }}
              className={button}
            >
              <ExternalLink className="size-4 shrink-0" />
              {t("Ver la videollamada")}
            </button>
          </div>
        </div>
      </div>
    </Popover>
  );
}
