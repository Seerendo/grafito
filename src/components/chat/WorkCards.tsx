import { ChevronDown, EllipsisVertical } from "lucide-react";
import { createElement, lazy, Suspense, useRef, useState } from "react";
import { cardChanged, useCardsOf, useWorkCards, type Card } from "@/app/chat/work-cards";
import { useDesktopWindows } from "@/app/desktop-windows";
import { t } from "@/app/i18n";
import { DOT, INK, showDay } from "@/app/projects/look";
import { failed, iconOf, localDay, stepName, tried } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Chooser } from "@/components/ui/Chooser";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { copyText } from "@/lib/clipboard";
import { packageUpdate } from "@/server/packages.functions";
import type { Step } from "@/server/projects/packages";
import { workSteps } from "@/server/work-views.functions";
import { Dot } from "../projects/parts";
import { Avatar } from "@/components/ui/Avatar";
import { ToPackage } from "./ToPackage";

/** Its form is only read by who takes a step. */
const TakeStep = lazy(() =>
  import("../projects/work/StepDialog").then((all) => ({ default: all.TakeStep })),
);

/**
 * The packages a message names, under it: how each one is now, and what is done most with it
 * without leaving the conversation. Each person sees those they reach, and no other is told of.
 */
export function WorkCards({ refs }: { refs: readonly string[] }) {
  useCardsOf(refs);
  const cards = useWorkCards((state) => state.cards);
  const me = useWorkCards((state) => state.me);
  const shown = refs.filter((ref) => cards[ref] !== null);
  if (!shown.length) return null;
  return (
    <div className="mt-1.5 grid max-w-xl gap-1.5 whitespace-normal">
      {shown.map((ref) => {
        const card = cards[ref];
        return card ? (
          <WorkCard key={ref} called={ref} card={card} me={me} />
        ) : (
          // As tall as it will be: what is being read does not move.
          <div
            key={ref}
            aria-hidden="true"
            className="h-19 rounded-lg border border-line bg-surface pointer-coarse:h-23"
          />
        );
      })}
    </div>
  );
}

function WorkCard({ called, card, me }: { called: string; card: Card; me: string }) {
  const { package: item, works } = card;
  const menu = useContextMenu();
  const [writing, setWriting] = useState(false);
  const open = () => useDesktopWindows.getState().open({ kind: "projects", work: item.ref });
  const day = item.deadline ?? item.endDate;
  const late = !item.closed && day !== null && day < localDay();
  const take = async () => {
    const data = { id: item.id, version: item.version, patch: { assigneeId: me } };
    if (await tried(packageUpdate({ data }))) toast(t("{0} es tuya", { 0: item.ref }));
    cardChanged(called);
  };
  const share = () => {
    const link = `${window.location.origin}/projects?work=${item.ref}`;
    void copyText(link).then((done) => toast(done ? t("Enlace copiado") : link));
  };
  return (
    <article
      data-ui="work-card"
      data-ref={item.ref}
      aria-label={`${item.ref} ${item.title}`}
      className="@container flex h-19 min-w-0 items-start gap-2.5 rounded-lg border border-line bg-surface py-2 pr-1 pl-3 text-sm leading-tight pointer-coarse:h-23"
    >
      {createElement(iconOf(item.type.icon), {
        "aria-label": t(item.type.name),
        className: `mt-1.5 size-4 shrink-0 pointer-coarse:mt-2.5 ${INK[item.type.color] ?? INK.slate}`,
      })}
      <div className="grid min-w-0 flex-1 gap-0.5">
        <button
          type="button"
          onClick={open}
          title={item.title}
          className="flex h-7 min-w-0 items-center gap-2 text-left hover:underline pointer-coarse:h-9"
        >
          <span className="shrink-0 font-mono text-xs text-muted">{item.ref}</span>
          <span
            className={`truncate font-medium ${item.closed ? "text-muted line-through" : "text-fg"}`}
          >
            {item.title}
          </span>
        </button>
        <div className="flex h-7 min-w-0 items-center gap-3 text-xs text-muted @max-sm:-ml-6.5 @max-sm:gap-2 pointer-coarse:h-11">
          <Status called={called} card={card} works={works} />
          {item.assigneeId ? (
            <>
              {/* With no room for the name, whose face it is. */}
              <span title={item.assigneeName} className="hidden shrink-0 @max-sm:inline">
                <Avatar
                  id={item.assigneeId}
                  name={item.assigneeName}
                  className="size-6 text-[10px]"
                />
              </span>
              <span className="min-w-0 truncate @max-sm:sr-only" title={item.assigneeName}>
                {item.assigneeName}
              </span>
            </>
          ) : (
            <span className="min-w-0 truncate">{t("Sin asignar")}</span>
          )}
          {day ? (
            <span
              title={late ? t("Venció el {0}", { 0: showDay(day) }) : undefined}
              className={`shrink-0 ${late ? "text-danger" : ""}`}
            >
              {late ? (
                <>
                  <span className="@max-sm:hidden">{t("Venció el {0}", { 0: showDay(day) })}</span>
                  <span className="hidden @max-sm:inline">{showDay(day)}</span>
                </>
              ) : (
                showDay(day)
              )}
            </span>
          ) : null}
        </div>
      </div>
      <button
        type="button"
        aria-label={t("Acciones de {0}", { 0: item.ref })}
        title={t("Acciones de {0}", { 0: item.ref })}
        onClick={(event) =>
          menu.open(event, [
            { label: t("Abrir"), onClick: open },
            { label: t("Comentar en la tarea"), onClick: () => setWriting(true) },
            ...(works && !item.closed && item.assigneeId !== me
              ? [{ label: t("Asignármela"), onClick: () => void take() }]
              : []),
            { label: t("Copiar enlace"), onClick: share },
          ])
        }
        className="grid size-8 shrink-0 place-items-center rounded text-muted hover:bg-elevated hover:text-fg pointer-coarse:size-11"
      >
        <EllipsisVertical className="size-4" />
      </button>
      {menu.element}
      {writing ? <ToPackage to={item} onClose={() => setWriting(false)} /> : null}
    </article>
  );
}

/** Its state; for who works in the project, a way to take it to another. */
function Status({ called, card, works }: { called: string; card: Card; works: boolean }) {
  const { package: item } = card;
  const button = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [stepId, setStepId] = useState("");
  if (!works) return <Dot tag={item.status} />;
  const ask = async () => {
    setSteps(null);
    setAsking(true);
    const answer = await workSteps({ data: { id: item.id } }).catch(() => null);
    if (answer?.ok && answer.steps.length) return setSteps(answer.steps);
    setAsking(false);
    if (answer?.ok) toast(t("Desde aquí no puedes llevarlo a otro estado."));
    else toast(t(failed(answer).error), "danger");
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-label={t("Estado: {0}. Cambiarlo", { 0: t(item.status.name) })}
        title={t("Cambiar el estado")}
        onClick={() => void ask()}
        className="-ml-1.5 flex h-7 max-w-44 min-w-0 shrink-0 @max-sm:max-w-28 items-center gap-1 rounded px-1.5 hover:bg-elevated hover:text-fg pointer-coarse:h-11"
      >
        <Dot tag={item.status} />
        <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
      </button>
      {asking ? (
        <Chooser
          label={t("Estado")}
          anchor={() => button.current}
          value={item.status.id}
          choices={
            steps && [
              {
                id: item.status.id,
                name: t(item.status.name),
                dot: DOT[item.status.color] ?? DOT.slate,
              },
              ...steps.map((step) => ({
                id: step.id,
                name: t(step.to.name),
                hint: stepName(step),
                dot: DOT[step.to.color] ?? DOT.slate,
              })),
            ]
          }
          onPick={(id) => {
            setAsking(false);
            if (id !== item.status.id) setStepId(id);
          }}
          onClose={() => setAsking(false)}
        />
      ) : null}
      {stepId ? (
        <Suspense>
          <TakeStep
            id={item.id}
            stepId={stepId}
            onClose={() => setStepId("")}
            onDone={(waiting) => {
              setStepId("");
              if (waiting) toast(t("Queda esperando a que lo aprueben."));
              cardChanged(called);
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}
