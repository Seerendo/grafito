import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { t } from "@/app/i18n";
import { DOT, FIELD } from "@/app/projects/look";
import { DAYS, hasNaN, NONE, NOT_NUMBER, patchOf, textOf } from "@/app/projects/package-form";
import { choicesOf, nameOfField, writtenIn, type Choice } from "@/app/projects/views";
import { failed, stepName } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { packageUpdate } from "@/server/packages.functions";
import type { FoundPackage, WorkOptions } from "@/server/projects/query";
import type { Step } from "@/server/projects/packages";
import { workOptions, workSteps } from "@/server/work-views.functions";
import { Chooser } from "@/components/ui/Chooser";
import { Dot } from "../parts";
import { TakeStep } from "../work/StepDialog";

/** What each project has its own of. */
const OF_PROJECT = new Set([
  "assigneeId",
  "responsibleId",
  "teamId",
  "targetVersionId",
  "sprintId",
]);

const valueOf = (item: FoundPackage, column: string): string => {
  const values: Record<string, string | null | undefined> = {
    title: item.title,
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

/** One value of a package, changed where it is shown: Enter or leaving it saves, Escape does not. */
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
    const patch = patchOf(written, value);
    if (hasNaN(patch)) return toast(t(NOT_NUMBER), "danger");
    // Nothing written is nothing done.
    if (patch.progress === null) patch.progress = 0;
    sent.current = true;
    const answer = await packageUpdate({
      data: { id: item.id, version: item.version, patch },
    }).catch(() => null);
    if (!answer?.ok) {
      const { error, fields } = failed(answer);
      toast(t(fields[0]?.message ?? error, fields[0]?.vars), "danger");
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
    const every = withOwn(
      list.map((one) => (one.id === "me" ? { id: options.me, name: one.name } : one)),
      was,
      item,
      column,
    );
    const dots = column === "priorityId" || column === "severityId";
    const said = every.find((one) => one.id === (picked ?? was))?.name ?? "—";
    return (
      <>
        {here}
        <span className={picked === null ? "" : "text-muted"}>{said}</span>
        {picked === null ? (
          <Chooser
            label={label}
            anchor={cell}
            value={was}
            choices={
              apart && !own
                ? null
                : [
                    { id: "", name: t(NONE[column] ?? "Ninguno") },
                    ...every.map((one) => ({ ...one, ...(dots ? { dot: color(one.id) } : {}) })),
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
    <input
      autoFocus
      type={DAYS.has(written) ? "date" : "text"}
      aria-label={label}
      defaultValue={was}
      maxLength={column === "title" ? 300 : 900}
      onKeyDown={(event) => {
        if (event.key === "Enter") void save(event.currentTarget.value);
        else escape(event);
      }}
      onBlur={(event) => !sent.current && void save(event.currentTarget.value)}
      className={`${FIELD} ${column === "title" ? "min-w-64" : "min-w-40"}`}
    />
  );
}

/** The one it has, even if it is no longer offered. */
function withOwn(list: Choice[], was: string, item: FoundPackage, column: string): Choice[] {
  if (!was || list.some((one) => one.id === was)) return list;
  const names: Record<string, string | undefined> = {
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
