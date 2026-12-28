import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import {
  asks,
  DAYS,
  evidenceIn,
  lacking,
  LONG,
  NONE,
  optionsOf,
  patchOf,
  type Form,
  type Lists,
  type Option,
} from "@/app/projects/package-form";
import {
  failed,
  fieldName,
  fieldOf,
  labelOf,
  useSecretCheck,
  type Failure,
  stepName,
} from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { isEmpty, nameOf, type FieldValue } from "@/domain/projects/fields";
import { packageForm, packageState, packageStep } from "@/server/packages.functions";
import type { ReadPackage } from "@/server/projects/package-parts";
import type { PackagePatch, Step } from "@/server/projects/packages";
import { projectPeople } from "@/server/projects.functions";
import { Labeled } from "../parts";
import { FieldInput, type FieldLists } from "./CustomFields";

/** What taking a step sends, and what it answers. */
type Send = (ask: {
  id: string;
  version: number;
  transition: string;
  comment: string;
  patch: PackagePatch;
}) => Promise<{ ok: true; waiting: boolean } | { ok: false }>;
const take: Send = (data) => packageStep({ data });

/**
 * One field: a list to choose from, or something to write. Written (`lazy`), it is sent when it is
 * left; until then a new reading does not touch it.
 */
export function Control({
  field,
  label,
  value,
  own,
  lists,
  lazy = false,
  onChange,
}: {
  field: string;
  label: string;
  value: string;
  /** The one it has, when it is not among those to choose. */
  own?: Option;
  lists: Lists;
  lazy?: boolean;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const list = optionsOf(field, lists);
  if (list) {
    const all = own && value && !list.some((one) => one.id === value) ? [own, ...list] : list;
    return (
      <Labeled label={label}>
        <Select value={value} onChange={onChange}>
          {NONE[field] || !value ? <option value="">{t(NONE[field] ?? "—")}</option> : null}
          {all.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </Select>
      </Labeled>
    );
  }
  const shown = lazy ? (draft ?? value) : value;
  const write = (next: string) => (lazy ? setDraft(next) : onChange(next));
  const leave = () => {
    if (draft !== null && draft !== value) onChange(draft);
    setDraft(null);
  };
  return (
    <Labeled label={label}>
      {LONG.has(field) ? (
        <textarea
          value={shown}
          maxLength={50_000}
          onChange={(event) => write(event.target.value)}
          onBlur={leave}
          className={AREA}
        />
      ) : (
        <input
          type={DAYS.has(field) ? "date" : "text"}
          value={shown}
          maxLength={900}
          onChange={(event) => write(event.target.value)}
          onBlur={leave}
          onKeyDown={(event) => {
            if (event.key === "Enter" && lazy) event.currentTarget.blur();
          }}
          className={FIELD}
        />
      )}
    </Labeled>
  );
}

/** Why something was refused, field by field; when somebody else was faster, a way to see it. */
export function Trouble({
  failure,
  pkg,
  beside = [],
  onSee,
}: {
  failure: Failure;
  pkg: ReadPackage;
  /** Fields whose faults are already shown beside them. */
  beside?: readonly string[];
  onSee: () => void;
}) {
  const fields = failure.fields.filter(
    (one) => !beside.includes(one.field) && !beside.includes(fieldOf(one.field)),
  );
  return (
    <div role="alert" className="mb-4 grid gap-2 rounded-xl border border-danger/40 p-3 text-sm">
      <p className="text-danger">{t(failure.error)}</p>
      {fields.length ? (
        <ul className="grid gap-0.5 text-muted">
          {fields.map((one) => (
            <li key={one.field + one.message}>
              {labelOf(one.field, pkg.form)}: {t(one.message, one.vars)}
            </li>
          ))}
        </ul>
      ) : null}
      {failure.code === "conflict" ? (
        <button type="button" onClick={onSee} className={`${PLAIN} justify-self-start`}>
          {t("Ver cómo está ahora")}
        </button>
      ) : null}
    </div>
  );
}

/** A step that asks for something before it is taken: a comment, how it ended, what is missing. */
export function StepDialog({
  pkg,
  step,
  lists,
  fieldLists,
  send = take,
  onClose,
  onDone,
  onReload,
}: {
  pkg: ReadPackage;
  step: Step;
  lists: Lists;
  fieldLists: FieldLists;
  send?: Send;
  onClose: () => void;
  /** `waiting`: it was asked, and others have to approve it. */
  onDone: (waiting: boolean) => void;
  /** Reads the package again; what is written here stays. */
  onReload: () => Promise<unknown>;
}) {
  const [{ columns: missing, custom }] = useState(() => lacking(pkg, step));
  const [comment, setComment] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [own, setOwn] = useState<Record<string, FieldValue | null>>({});
  const [trouble, setTrouble] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const secret = useSecretCheck();
  const evidence = evidenceIn(pkg);
  const open = step.childrenClosed && pkg.children.some((child) => !child.closed);
  const go = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!(await secret.check([comment], "send"))) return;
    setBusy(true);
    const patch = Object.assign(
      {},
      ...Object.entries(values)
        .filter(([, value]) => value)
        .map(([field, value]) => patchOf(field, value)),
    ) as PackagePatch;
    const fields = Object.fromEntries(Object.entries(own).filter(([, value]) => !isEmpty(value)));
    if (Object.keys(fields).length) patch.fields = fields;
    const answer = await send({
      id: pkg.id,
      version: pkg.version,
      transition: step.id,
      comment,
      patch,
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onDone(answer.waiting);
    else setTrouble(failed(answer));
  };
  const put = (field: string) => (value: string) =>
    setValues((before) => ({ ...before, [field]: value }));
  /** What the server said of one field, beside it. */
  const faultOf = (name: string) =>
    trouble?.fields
      .filter((one) => one.field === name || fieldOf(one.field) === name)
      .map((one) => t(one.message, one.vars))
      .join(" ") ?? "";
  const beside = [...missing, ...custom.map((item) => nameOf(item.field.id))];
  return (
    <Modal title={stepName(step)} onClose={onClose} keepOpen>
      <form onSubmit={(event) => void go(event)} data-ui="work-step" className="grid gap-4">
        {step.approval ? (
          <p className="text-sm text-muted">{t("Otras personas tienen que aprobarlo.")}</p>
        ) : null}
        {step.evidence > evidence ? (
          <p className="text-sm text-danger">
            {t("Faltan evidencias: {have} de {need}.", { have: evidence, need: step.evidence })}
          </p>
        ) : null}
        {open ? (
          <p className="text-sm text-danger">
            {t("Tiene paquetes dentro sin cerrar: hay que cerrarlos antes.")}
          </p>
        ) : null}
        <Labeled label={step.comment ? t("Comentario") : t("Comentario (opcional)")}>
          <textarea
            autoFocus
            required={step.comment}
            value={comment}
            maxLength={50_000}
            onChange={(event) => setComment(event.target.value)}
            className={AREA}
          />
        </Labeled>
        {step.closes ? (
          <Control
            field="resolutionId"
            label={
              step.fields.map(fieldOf).includes("resolutionId")
                ? t("Resolución")
                : t("Resolución (opcional)")
            }
            value={values.resolutionId ?? pkg.resolutionId ?? ""}
            lists={lists}
            onChange={put("resolutionId")}
          />
        ) : null}
        {missing.map((field) => (
          <div key={field} className="grid gap-1">
            <Control
              field={field}
              label={labelOf(field)}
              value={values[field] ?? ""}
              lists={lists}
              onChange={put(field)}
            />
            {faultOf(field) ? (
              <span role="alert" className="text-xs text-danger">
                {faultOf(field)}
              </span>
            ) : null}
          </div>
        ))}
        {custom.map((item) => (
          <FieldInput
            key={item.field.id}
            field={item.field}
            label={fieldName(item)}
            value={own[item.field.id] ?? null}
            lists={fieldLists}
            names={pkg.links}
            error={faultOf(nameOf(item.field.id))}
            onChange={(value) => setOwn((before) => ({ ...before, [item.field.id]: value }))}
          />
        ))}
        {trouble ? (
          <Trouble
            failure={trouble}
            pkg={pkg}
            beside={beside}
            onSee={() => {
              setTrouble(null);
              void onReload();
            }}
          />
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button
            type="submit"
            disabled={busy || (step.comment && !comment.trim())}
            className={PRIMARY}
          >
            {stepName(step)}
          </button>
        </div>
      </form>
      {secret.element}
    </Modal>
  );
}

/**
 * Take a step of a package that is not on the screen: from a board or a table. With nothing to ask
 * it is taken at once; otherwise its dialog says what it needs.
 */
export function TakeStep({
  id,
  stepId,
  send = take,
  onClose,
  onDone,
}: {
  id: string;
  stepId: string;
  send?: Send;
  onClose: () => void;
  onDone: (waiting: boolean) => void;
}) {
  const [found, setFound] = useState<{ pkg: ReadPackage; me: string } | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [people, setPeople] = useState<Option[]>([]);
  const latest = useRef({ send, onClose, onDone });
  latest.current = { send, onClose, onDone };
  const read = useCallback(async () => {
    const answer = await packageState({ data: { ref: id } }).catch(() => null);
    if (!answer?.ok) {
      toast(t(failed(answer).error), "danger");
      latest.current.onClose();
      return null;
    }
    return { pkg: answer.package, me: answer.me };
  }, [id]);
  useEffect(() => {
    let live = true;
    void (async () => {
      const now = await read();
      if (!live || !now) return;
      const { pkg } = now;
      const step = pkg.steps.find((one) => one.id === stepId);
      if (!step) {
        toast(t("Desde su estado no puedes llevarlo a ese."), "danger");
        return latest.current.onClose();
      }
      // A result may be said when it is closed, but here nobody has to stop for it.
      if (!asks(pkg, { ...step, closes: false })) {
        const answer = await latest.current
          .send({ id: pkg.id, version: pkg.version, transition: step.id, comment: "", patch: {} })
          .catch(() => null);
        if (answer?.ok) return latest.current.onDone(answer.waiting);
        toast(t(failed(answer).error), "danger");
        return latest.current.onClose();
      }
      const [lists, who] = await Promise.all([
        packageForm({ data: { projectId: pkg.projectId } }).catch(() => null),
        projectPeople({ data: { id: pkg.projectId } }).catch(() => null),
      ]);
      if (!live) return;
      if (lists?.ok) setForm(lists);
      if (who?.ok) setPeople(who.people);
      setFound(now);
    })();
    return () => {
      live = false;
    };
  }, [read, stepId]);
  const step = found?.pkg.steps.find((one) => one.id === stepId);
  if (!found || !step) return null;
  return (
    <StepDialog
      pkg={found.pkg}
      step={step}
      lists={{ form, people }}
      fieldLists={{ people, teams: form?.teams ?? [], me: found.me }}
      send={send}
      onReload={async () => setFound((await read()) ?? found)}
      onClose={onClose}
      onDone={onDone}
    />
  );
}
