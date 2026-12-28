import {
  ArrowLeft,
  Bell,
  CalendarClock,
  CalendarPlus,
  Check,
  FolderKanban,
  Link2,
  Pencil,
  SquareCheck,
  Users,
  Video,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { alertWords } from "@/app/calendar/words";
import {
  doPlan,
  enterPlan,
  onPlansChanged,
  planWhen,
  showCalls,
  usePlans,
} from "@/app/calls/plans";
import { useDesktopWindows } from "@/app/desktop-windows";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import { Prose } from "@/components/projects/work/PackageParts";
import { planOpen, planOver, type PlannedCall } from "@/domain/call-plans";
import { copyText } from "@/lib/clipboard";
import { planRead } from "@/server/calls.functions";
import { PLAIN, PRIMARY } from "./look";
import { PlanForm, type PlanSeed } from "./PlanForm";

const ANSWER = { yes: "Asistirá", no: "No asistirá", none: "Sin responder" };

/** Goes up now and then: whether one may be entered depends on the hour. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const mayEnter = (plan: PlannedCall, now: number) =>
  plan.me !== null && !plan.cancelled && planOpen(plan, now);

/** Will they come? The one chosen is marked, and may be changed. */
export function Answers({ plan }: { plan: PlannedCall }) {
  if (plan.me === null || plan.me === "host" || plan.cancelled) return null;
  return (
    <div role="group" aria-label={t("¿Asistirás?")} className="flex flex-wrap gap-2">
      {(["yes", "no"] as const).map((one) => (
        <button
          key={one}
          type="button"
          aria-pressed={plan.me === one}
          onClick={() => void doPlan(plan.id, one)}
          className={`${PLAIN} ${plan.me === one ? "border-accent bg-elevated font-medium" : ""}`}
        >
          {one === "yes" ? <Check className="size-4" /> : <X className="size-4" />}
          {one === "yes" ? t("Asistiré") : t("No asistiré")}
        </button>
      ))}
    </div>
  );
}

/** Those of one person, a project or a package. */
export function PlanRows({ plans }: { plans: PlannedCall[] }) {
  const now = useMinute();
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
      {plans.map((plan) => (
        <li
          key={plan.id}
          data-plan={plan.name}
          className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-sm"
        >
          <button
            type="button"
            onClick={() => showCalls({ plan: plan.id })}
            className="grid min-w-48 flex-1 gap-0.5 text-left"
          >
            <span className="font-medium [overflow-wrap:anywhere] hover:underline">
              {plan.name}
            </span>
            <span className="text-muted first-letter:uppercase">{planWhen(plan)}</span>
            <span className="text-xs text-muted">
              {[
                plan.me === "host" ? t("La diriges tú") : t("La dirige {0}", { 0: plan.host.name }),
                plan.people.length === 1
                  ? t("1 persona convocada")
                  : t("{0} personas convocadas", { 0: plan.people.length }),
                plan.project?.name,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </button>
          {plan.me === "none" && !planOver(plan, now) ? (
            <span className="rounded-full bg-elevated px-2.5 py-1 text-xs">
              {t("Sin responder")}
            </span>
          ) : null}
          {mayEnter(plan, now) ? (
            <button type="button" onClick={() => void enterPlan(plan)} className={PRIMARY}>
              <Video className="size-4" />
              {t("Entrar")}
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** The button that plans one, with its form. */
export function PlanButton({ seed, className = PLAIN }: { seed?: PlanSeed; className?: string }) {
  const [making, setMaking] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setMaking(true)} className={className}>
        <CalendarPlus className="size-4" />
        {t("Agendar videollamada")}
      </button>
      {making ? <PlanForm seed={seed} onClose={() => setMaking(false)} /> : null}
    </>
  );
}

/** Of a project: those to come and those that were. */
export function ProjectPlans({
  project,
  may,
}: {
  project: { id: string; name: string };
  may: boolean;
}) {
  const next = usePlans({ projectId: project.id });
  const past = usePlans({ projectId: project.id, past: true });
  const now = useMinute();
  const over = past.plans?.filter((plan) => planOver(plan, now)) ?? [];
  return (
    <div data-ui="project-calls" className="mx-auto grid w-full max-w-4xl gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-base font-semibold">{t("Próximas videollamadas")}</h2>
        {may ? <PlanButton seed={{ project }} /> : null}
      </div>
      {next.error ? (
        <p role="alert" className="text-sm text-danger">
          {t(next.error)}
        </p>
      ) : !next.plans ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : next.plans.length ? (
        <PlanRows plans={next.plans} />
      ) : (
        <p className="rounded-xl border border-dashed border-line p-6 text-sm text-muted">
          {t("No hay ninguna agendada en este proyecto.")}
        </p>
      )}
      {over.length ? (
        <section className="grid gap-3">
          <h2 className="text-base font-semibold">{t("Anteriores")}</h2>
          <PlanRows plans={over} />
        </section>
      ) : null}
    </div>
  );
}

/** Those a package is spoken of in, while there is one to come. */
export function PackagePlans({ packageId }: { packageId: string }) {
  const { plans } = usePlans({ packageId });
  if (!plans?.length) return null;
  return (
    <section data-ui="work-calls" className="grid gap-3">
      <h2 className="text-base font-semibold">{t("Videollamadas")}</h2>
      <PlanRows plans={plans} />
    </section>
  );
}

/** One that is planned: what it is about, who is in it and which work. */
export function PlanPage({ id, onBack }: { id: string; onBack: () => void }) {
  const [plan, setPlan] = useState<PlannedCall | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const now = useMinute();
  const load = useCallback(async () => {
    const answer = await planRead({ data: { id } }).catch(() => null);
    setPlan(answer?.ok ? answer.plan : null);
    setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
  }, [id]);
  useEffect(() => {
    void load();
    return onPlansChanged(() => void load());
  }, [load]);
  const share = () => {
    const link = `${window.location.origin}/calls?plan=${id}`;
    void copyText(link).then((done) => toast(done ? t("Enlace copiado") : link));
  };
  const host = plan?.me === "host" && !plan.cancelled;
  const line = "flex items-start gap-3";
  const icon = "mt-0.5 size-4 shrink-0 text-faint";
  return (
    <div data-ui="call-plan" className="min-h-0 flex-1 overflow-y-auto p-4 @3xl:p-6">
      <div className="mx-auto grid max-w-4xl gap-5">
        <button
          type="button"
          onClick={onBack}
          className="flex h-9 items-center gap-2 justify-self-start rounded-md px-2 text-sm text-muted hover:bg-elevated hover:text-fg"
        >
          <ArrowLeft className="size-4" />
          {t("Videollamadas")}
        </button>
        {!plan ? (
          <p role={error ? "alert" : "status"} className="text-sm text-muted">
            {error ? t(error) : t("Cargando…")}
          </p>
        ) : (
          <>
            <header className="flex flex-wrap items-start gap-3">
              <div className="min-w-60 flex-1">
                <h1
                  className={`text-2xl font-semibold [overflow-wrap:anywhere] ${plan.cancelled ? "line-through" : ""}`}
                >
                  {plan.name}
                </h1>
                <p className="mt-1 text-muted first-letter:uppercase">{planWhen(plan)}</p>
                {plan.cancelled ? (
                  <p role="status" className="mt-1 text-sm text-danger">
                    {t("Está cancelada.")}
                  </p>
                ) : null}
              </div>
              {mayEnter(plan, now) ? (
                <button type="button" onClick={() => void enterPlan(plan)} className={PRIMARY}>
                  <Video className="size-4" />
                  {t("Entrar")}
                </button>
              ) : null}
              {plan.cancelled ? null : (
                <button type="button" onClick={share} className={PLAIN}>
                  <Link2 className="size-4" />
                  {t("Copiar enlace")}
                </button>
              )}
              {host ? (
                <>
                  <button type="button" onClick={() => setEditing(true)} className={PLAIN}>
                    <Pencil className="size-4" />
                    {t("Editar")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCancelling(true)}
                    className="h-11 rounded-md border border-danger/50 px-4 text-sm text-danger"
                  >
                    {t("Cancelar la videollamada")}
                  </button>
                </>
              ) : null}
            </header>
            {planOver(plan, now) ? null : <Answers plan={plan} />}
            {mayEnter(plan, now) || planOver(plan, now) || plan.me === null ? null : (
              <p className={`${line} text-sm text-muted`}>
                <CalendarClock aria-hidden="true" className={icon} />
                {t("Se podrá entrar quince minutos antes de la hora.")}
              </p>
            )}
            <div className="grid gap-6 @3xl:grid-cols-[minmax(0,1fr)_18rem]">
              <div className="grid min-w-0 content-start gap-6">
                {plan.description ? (
                  <section className="grid gap-2">
                    <h2 className="text-base font-semibold">{t("Descripción")}</h2>
                    <Prose source={plan.description} title={plan.name} />
                  </section>
                ) : null}
                {plan.packages.length ? (
                  <section data-ui="plan-work" className="grid gap-2">
                    <h2 className="text-base font-semibold">{t("Paquetes de trabajo")}</h2>
                    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
                      {plan.packages.map((one) => (
                        <li key={one.id}>
                          <button
                            type="button"
                            onClick={() =>
                              useDesktopWindows.getState().open({ kind: "projects", work: one.ref })
                            }
                            className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-elevated"
                          >
                            <SquareCheck
                              aria-hidden="true"
                              className="size-4 shrink-0 text-muted"
                            />
                            <span className="font-mono text-xs text-muted">{one.ref}</span>
                            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                              {one.title}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
              </div>
              <aside className="grid content-start gap-4 text-sm">
                {plan.project ? (
                  <button
                    type="button"
                    onClick={() =>
                      useDesktopWindows.getState().open({
                        kind: "projects",
                        project: plan.project!.id,
                        tab: "videollamadas",
                      })
                    }
                    className={`${line} text-left hover:underline`}
                  >
                    <FolderKanban aria-hidden="true" className={icon} />
                    {plan.project.name}
                  </button>
                ) : null}
                <p className={line}>
                  <Bell aria-hidden="true" className={icon} />
                  {plan.alert === null ? t("Sin aviso") : alertWords(plan.alert, false)}
                </p>
                <div className={line}>
                  <Users aria-hidden="true" className={icon} />
                  <ul data-ui="plan-people" className="grid min-w-0 flex-1 gap-2">
                    <li>
                      {plan.host.name}
                      <span className="block text-xs text-muted">{t("Dirige")}</span>
                    </li>
                    {plan.people.map((one) => (
                      <li key={one.id}>
                        {one.name}
                        <span className="block text-xs text-muted">{t(ANSWER[one.answer])}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </aside>
            </div>
            {editing ? <PlanForm plan={plan} onClose={() => setEditing(false)} /> : null}
            {cancelling ? (
              <Sure
                title={t("Cancelar la videollamada")}
                text={t("Sale del calendario de todas las personas convocadas, y se les avisa.")}
                action={t("Cancelar la videollamada")}
                onClose={() => setCancelling(false)}
                onYes={async () => {
                  setCancelling(false);
                  if (await doPlan(plan.id, "cancel")) onBack();
                }}
              />
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
