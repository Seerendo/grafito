import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { t } from "@/app/i18n";
import { FIELD } from "@/app/projects/look";
import { DAYS, hasNaN, NOT_NUMBER, patchOf, textOf } from "@/app/projects/package-form";
import { choicesOf, nameOfField, type Choice } from "@/app/projects/views";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { packageUpdate } from "@/server/packages.functions";
import type { FoundPackage, WorkOptions } from "@/server/projects/query";
import type { Step } from "@/server/projects/packages";
import { workSteps } from "@/server/work-views.functions";
import { TakeStep } from "../work/StepDialog";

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
  };
  return values[column] ?? "";
};

/** One value of a package, changed where it is shown: Enter or leaving it saves, Escape does not. */
export function CellEditor({
  item,
  column,
  options,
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
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [stepId, setStepId] = useState("");
  const sent = useRef(false);
  const latest = useRef(onClose);
  latest.current = onClose;
  const status = column === "statusId";
  useEffect(() => {
    if (!status) return;
    let live = true;
    void workSteps({ data: { id: item.id } })
      .catch(() => null)
      .then((answer) => {
        if (!live) return;
        if (answer?.ok) return setSteps(answer.steps);
        toast(t(failed(answer).error), "danger");
        latest.current();
      });
    return () => {
      live = false;
    };
  }, [status, item.id]);
  const label = nameOfField(column, options.fields);
  const was = valueOf(item, column);
  const save = async (value: string) => {
    if (sent.current) return;
    if (value === was) return onClose();
    const patch = patchOf(column, value);
    if (hasNaN(patch)) return toast(t(NOT_NUMBER), "danger");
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
  if (status) {
    if (stepId) return <TakeStep id={item.id} stepId={stepId} onClose={onClose} onDone={onDone} />;
    if (!steps) return <span className="text-muted">{t("Cargando…")}</span>;
    return (
      <select
        autoFocus
        aria-label={label}
        value=""
        onKeyDown={escape}
        onBlur={() => !stepId && onClose()}
        onChange={(event) => setStepId(event.target.value)}
        className={`${FIELD} min-w-40`}
      >
        <option value="">{t(item.status.name)}</option>
        {steps.map((step) => (
          <option key={step.id} value={step.id}>
            {t("{0} → {1}", { 0: t(step.name), 1: t(step.to.name) })}
          </option>
        ))}
      </select>
    );
  }
  const list = choicesOf(column, options);
  if (list) {
    const all = withOwn(
      list.map((one) => (one.id === "me" ? { id: options.me, name: one.name } : one)),
      was,
      item,
      column,
    );
    return (
      <select
        autoFocus
        aria-label={label}
        defaultValue={was}
        onKeyDown={escape}
        onBlur={() => !sent.current && onClose()}
        onChange={(event) => void save(event.target.value)}
        className={`${FIELD} min-w-40`}
      >
        <option value="">—</option>
        {all.map((one) => (
          <option key={one.id} value={one.id}>
            {one.name}
          </option>
        ))}
      </select>
    );
  }
  return (
    <input
      autoFocus
      type={DAYS.has(column) ? "date" : "text"}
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
