import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "@/app/i18n";
import { DOT, FIELD, INK } from "@/app/projects/look";
import { DAYS, NONE, patchOf, textOf, troubleOf } from "@/app/projects/package-form";
import { choicesOf, nameOfField, writtenIn, type Choice } from "@/app/projects/views";
import { failed, stepName } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { packageUpdate } from "@/server/packages.functions";
import type { FoundPackage, WorkOptions } from "@/server/projects/query";
import type { Step } from "@/server/projects/packages";
import { workOptions, workSteps } from "@/server/work-views.functions";
import { Chooser } from "@/components/ui/Chooser";
import { usePlacement } from "@/components/ui/use-placement";
import { Dot } from "../parts";
import { TakeStep } from "../work/StepDialog";

/** What each project has its own of. */
const OF_PROJECT = new Set([
  "typeId",
  "assigneeId",
  "responsibleId",
  "teamId",
  "targetVersionId",
  "sprintId",
]);

const valueOf = (item: FoundPackage, column: string): string => {
  const values: Record<string, string | null | undefined> = {
    title: item.title,
    typeId: item.type.id,
    priorityId: item.priority?.id,
    severityId: item.severity?.id,
    assigneeId: item.assigneeId,
    responsibleId: item.responsibleId,
    teamId: item.teamId,
    targetVersionId: item.targetVersion?.id,
    sprintId: item.sprint?.id,
    storyPoints: textOf("storyPoints", item.storyPoints),
    startDate: item.startDate,
    endDate: item.endDate,
    deadline: item.deadline,
    durationDays: textOf("durationDays", item.durationDays),
    notBefore: item.notBefore,
    actualStart: item.actualStart,
    actualEnd: item.actualEnd,
    estimatedMinutes: textOf("estimatedMinutes", item.estimatedMinutes),
    remainingMinutes: textOf("remainingMinutes", item.remainingMinutes),
    labels: item.labels.join(", "),
    progress: String(item.progress.percent),
  };
  return values[column] ?? "";
};

/**
 * One value of a package, changed where it is shown: Enter or leaving it saves, Escape does not.
 * What cannot be saved as it is written stays there, with what is wrong, to be put right.
 */
export function CellEditor({
  item,
  column,
  options: all,
  projectId,
  onClose,
  onDone,
}: {
  item: FoundPackage;
  column: string;
  options: WorkOptions;
  projectId: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const latest = useRef(onClose);
  latest.current = onClose;
  /** Over several projects, what can be chosen is what its own one has. */
  const [own, setOwn] = useState<WorkOptions | null>(null);
  const options = own ?? all;
  const apart = projectId === null && OF_PROJECT.has(column);
  useEffect(() => {
    if (!apart) return;
    let live = true;
    void workOptions({ data: { projectId: item.projectId } })
      .catch(() => null)
      .then((answer) => {
        if (!live) return;
        if (answer?.ok) return setOwn(answer);
        toast(t(failed(answer).error), "danger");
        latest.current();
      });
    return () => {
      live = false;
    };
  }, [apart, item.projectId]);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [stepId, setStepId] = useState("");
  /** Chosen, while it is saved. */
  const [picked, setPicked] = useState<string | null>(null);
  const place = useRef<HTMLSpanElement>(null);
  const sent = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  /** What is wrong with what is written. */
  const [trouble, setTrouble] = useState("");
  const said = useRef("");
  said.current = trouble;
  const troubleId = useId();
  // Closed by opening another cell, what was not saved is said too.
  useEffect(
    () => () => {
      if (said.current && !sent.current) toast(said.current, "danger");
    },
    [],
  );
  const status = column === "statusId";
  useEffect(() => {
    if (!status) return;
    let live = true;
    void workSteps({ data: { id: item.id } })
      .catch(() => null)
      .then((answer) => {
        if (!live) return;
        if (answer?.ok) {
          if (answer.steps.length) return setSteps(answer.steps);
          toast(t("Desde aquí no puedes llevarlo a otro estado."));
          return latest.current();
        }
        toast(t(failed(answer).error), "danger");
        latest.current();
      });
    return () => {
      live = false;
    };
  }, [status, item.id]);
  const label = nameOfField(column, options.fields);
  const written = writtenIn(item, column);
  const was = valueOf(item, written);
  const save = async (value: string) => {
    if (sent.current) return;
    if (value === was) return onClose();
    const wrong = troubleOf(written, value);
    if (wrong) {
      setTrouble(wrong);
      // Leaving it does not lose it either: back to it, once the focus has gone.
      requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
      return;
    }
    const patch = patchOf(written, value);
    // Nothing written is nothing done.
    if (patch.progress === null) patch.progress = 0;
    sent.current = true;
    const answer = await packageUpdate({
      data: { id: item.id, version: item.version, patch },
    }).catch(() => null);
    if (!answer?.ok) {
      const { error, fields, code } = failed(answer);
      const message = t(fields[0]?.message ?? error, fields[0]?.vars);
      if (input.current && (code === "invalid" || code === "failed")) {
        sent.current = false;
        setTrouble(message);
        if (document.activeElement === document.body) input.current.focus({ preventScroll: true });
        return;
      }
      toast(message, "danger");
    }
    onDone();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    sent.current = true;
    onClose();
  };
  const here = <span ref={place} hidden />;
  const cell = () => place.current?.closest("td, [data-cell]");
  const color = (id: string) =>
    DOT[options.choices.find((one) => one.id === id)?.color ?? ""] ?? DOT.slate;
  if (status) {
    if (stepId)
      return (
        <>
          <Dot tag={steps?.find((one) => one.id === stepId)?.to ?? item.status} />
          <TakeStep id={item.id} stepId={stepId} onClose={onClose} onDone={onDone} />
        </>
      );
    return (
      <>
        {here}
        <Dot tag={item.status} />
        <Chooser
          label={label}
          anchor={cell}
          value={item.status.id}
          choices={
            steps && [
              { id: item.status.id, name: t(item.status.name), dot: color(item.status.id) },
              ...steps.map((step) => ({
                id: step.id,
                name: t(step.to.name),
                hint: stepName(step),
                dot: color(step.to.id),
              })),
            ]
          }
          onPick={(id) => (id === item.status.id ? onClose() : setStepId(id))}
          onClose={onClose}
        />
      </>
    );
  }
  const list = choicesOf(column, options);
  if (list) {
    const type = column === "typeId";
    const every = withOwn(
      list
        // The types they do not make are not offered.
        .filter((one) => !type || !options.notMade.includes(one.id))
        .map((one) => (one.id === "me" ? { id: options.me, name: one.name } : one)),
      was,
      item,
      column,
    );
    const dotOf = (id: string) => {
      if (column === "priorityId" || column === "severityId") return { dot: color(id) };
      const own = type && options.types.find((one) => one.id === id)?.color;
      return own ? { dot: DOT[own] ?? DOT.slate } : {};
    };
    const ink = type && all.types.find((one) => one.id === (picked ?? was))?.color;
    const said = every.find((one) => one.id === (picked ?? was))?.name ?? "—";
    return (
      <>
        {here}
        <span
          className={
            ink
              ? `truncate text-xs font-semibold tracking-wide uppercase ${INK[ink] ?? INK.slate}`
              : picked === null
                ? ""
                : "text-muted"
          }
        >
          {said}
        </span>
        {picked === null ? (
          <Chooser
            label={label}
            anchor={cell}
            value={was}
            choices={
              apart && !own
                ? null
                : [
                    ...(type ? [] : [{ id: "", name: t(NONE[column] ?? "Ninguno") }]),
                    ...every.map((one) => ({ ...one, ...dotOf(one.id) })),
                  ]
            }
            onPick={(id) => {
              if (id !== was) setPicked(id);
              void save(id);
            }}
            onClose={onClose}
          />
        ) : null}
      </>
    );
  }
  return (
    <>
      <input
        ref={input}
        autoFocus
        aria-invalid={trouble !== ""}
        aria-describedby={trouble ? troubleId : undefined}
        onChange={() => setTrouble("")}
        type={DAYS.has(written) ? "date" : "text"}
        aria-label={label}
        defaultValue={was}
        maxLength={column === "title" ? 300 : 900}
        onKeyDown={(event) => {
          if (event.key === "Enter") void save(event.currentTarget.value);
          else escape(event);
        }}
        onBlur={(event) => !sent.current && void save(event.currentTarget.value)}
        className={`${FIELD} ${column === "title" ? "min-w-64" : "min-w-40"} ${trouble ? "border-danger" : ""}`}
      />
      {trouble ? <Trouble id={troubleId} text={trouble} anchor={() => input.current} /> : null}
    </>
  );
}

/** What is wrong, under its cell and over the table, which would cut it. */
function Trouble({ id, text, anchor }: { id: string; text: string; anchor: () => Element | null }) {
  const box = useRef<HTMLParagraphElement>(null);
  const style = usePlacement(anchor, box, true, 120);
  return createPortal(
    <p
      ref={box}
      id={id}
      role="alert"
      data-ui="cell-trouble"
      style={style}
      className="pointer-events-none fixed z-50 w-max max-w-[min(20rem,calc(100vw-1rem))] rounded-md border border-danger bg-surface px-3 py-2 text-sm text-danger shadow-2xl"
    >
      {text}
    </p>,
    document.body,
  );
}

/** The one it has, even if it is no longer offered. */
function withOwn(list: Choice[], was: string, item: FoundPackage, column: string): Choice[] {
  if (!was || list.some((one) => one.id === was)) return list;
  const names: Record<string, string | undefined> = {
    typeId: t(item.type.name),
    assigneeId: item.assigneeName,
    responsibleId: item.responsibleName,
    teamId: item.teamName,
    priorityId: item.priority?.name,
    severityId: item.severity?.name,
    targetVersionId: item.targetVersion?.name,
    sprintId: item.sprint?.name,
  };
  return [{ id: was, name: names[column] ?? "—" }, ...list];
}
