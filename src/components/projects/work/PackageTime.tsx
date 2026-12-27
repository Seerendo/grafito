import { Check, Pencil, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY, showDay } from "@/app/projects/look";
import { hoursFault, readHours } from "@/app/projects/time";
import { failed, showMinutes, tried, type Failure } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import { Modal } from "@/components/ui/Modal";
import { uuid } from "@/lib/uuid";
import type { PackageTime as Read, Remaining, TimeEntry, Warning } from "@/server/projects/time";
import { timeAdd, timeChange, timeDecide, timeOf, timeRemove } from "@/server/time.functions";
import { Labeled } from "../parts";
import { Section } from "./PackageParts";

const LIST = "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface";
const KINDS = ["Desarrollo", "Reunión", "Revisión", "Pruebas", "Documentación", "Soporte"];
const STATE: Record<TimeEntry["state"], string> = {
  open: "Sin aprobar",
  approved: "Aprobada",
  rejected: "Rechazada",
};

/** The day it is where the person is, which is the one they mean. */
const today = () => new Date().toLocaleDateString("sv-SE");

type Draft = { day: string; amount: string; kind: string; note: string };
const fresh = (): Draft => ({ day: today(), amount: "", kind: "", note: "" });

/** Said when somebody logs more than their working hours that day: kept, but they are told. */
function warn(warning: Warning): void {
  if (!warning) return;
  toast(
    warning.workday
      ? t("Ese día llevas {0}, más que tu jornada ({1}).", {
          0: showMinutes(warning.total),
          1: showMinutes(warning.workday),
        })
      : t("Ese día no es laborable en tu calendario, y llevas {0}.", {
          0: showMinutes(warning.total),
        }),
  );
}

/**
 * The hours of a package: its total, one's own, and those of everybody for whoever manages it.
 * Logging never changes the remaining effort: it is proposed, and the page confirms it.
 */
export function PackageTime({
  packageId,
  projectId,
  may,
  remaining,
  onRemaining,
}: {
  packageId: string;
  projectId: string;
  may: { work: boolean; manage: boolean };
  /** The remaining effort of the package as it is now. */
  remaining: number | null;
  /** Write it: through the package's own change. */
  onRemaining: (minutes: number) => void;
}) {
  const [read, setRead] = useState<Read | null>(null);
  const [pages, setPages] = useState(1);
  const [more, setMore] = useState<TimeEntry[]>([]);
  /** There are pages after those shown. */
  const [later, setLater] = useState(false);
  const [draft, setDraft] = useState<Draft>(fresh);
  // Made once for each entry: sending it twice writes it once.
  const [entryId, setEntryId] = useState(() => uuid());
  const [trouble, setTrouble] = useState<{ field: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [proposed, setProposed] = useState<number | null>(null);
  const [editing, setEditing] = useState<TimeEntry | null>(null);
  const [removing, setRemoving] = useState<TimeEntry | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const ids = useId();

  const load = useCallback(async () => {
    const answers = await Promise.all(
      Array.from({ length: pages }, (_, page) =>
        timeOf({ data: { packageId, page } }).catch(() => null),
      ),
    );
    const [first, ...rest] = answers;
    if (!first?.ok) return toast(t(failed(first ?? null).error), "danger");
    setRead(first.time);
    setMore(rest.flatMap((one) => (one?.ok ? one.time.entries : [])));
    const last = answers[answers.length - 1];
    setLater(last?.ok === true && last.time.more);
  }, [packageId, pages]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => setPicked(new Set()), [packageId]);

  const offer = (next: Remaining) =>
    setProposed(
      next.proposed !== null && next.proposed !== next.now && next.proposed !== remaining
        ? next.proposed
        : null,
    );

  const log = async (event: FormEvent) => {
    event.preventDefault();
    const minutes = readHours(draft.amount);
    const fault = !draft.day ? "Elige el día." : hoursFault(minutes);
    if (fault) return setTrouble({ field: draft.day ? "minutes" : "day", text: fault });
    setTrouble(null);
    setBusy(true);
    const answer = await timeAdd({
      data: { id: entryId, packageId, day: draft.day, minutes: minutes!, ...pick(draft) },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) {
      const failure: Failure = failed(answer);
      return setTrouble({ field: failure.fields[0]?.field ?? "", text: failure.error });
    }
    warn(answer.warning);
    offer(answer.remaining);
    setDraft({ ...fresh(), day: draft.day, kind: draft.kind });
    setEntryId(uuid());
    await load();
  };

  const decide = async (approve: boolean) => {
    const all = [...(read?.entries ?? []), ...more];
    const items = all
      .filter((one) => picked.has(one.id))
      .map(({ id, version }) => ({ id, version }));
    if (!items.length) return;
    if (await tried(timeDecide({ data: { projectId, approve, items } }))) {
      toast(approve ? t("Horas aprobadas.") : t("Horas rechazadas."));
      setPicked(new Set());
    }
    await load();
  };

  if (!read) return null;
  const entries = [...read.entries, ...more];
  const deciding = entries.filter((one) => one.may.decide);
  const field = (name: string) =>
    trouble?.field === name
      ? { "aria-invalid": true, "aria-describedby": `${ids}-trouble` }
      : trouble && !trouble.field && name === "minutes"
        ? { "aria-describedby": `${ids}-trouble` }
        : {};
  const facts = [
    [t("Apuntado en el paquete"), showMinutes(read.total)],
    [t("Estimado"), read.estimatedMinutes === null ? "—" : showMinutes(read.estimatedMinutes)],
    [t("Restante"), remaining === null ? "—" : showMinutes(remaining)],
    ...(read.everyone ? [] : [[t("Tuyas"), showMinutes(read.own)]]),
  ];

  return (
    <div data-ui="work-time">
      <Section title={t("Horas")}>
        <dl className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3 text-sm">
          {facts.map(([label, value]) => (
            <div key={label} className="grid content-start gap-1">
              <dt className="text-muted">{label}</dt>
              <dd className="font-medium tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>

        {read.may.log && may.work ? (
          <form
            onSubmit={(event) => void log(event)}
            aria-label={t("Apuntar horas")}
            className="grid gap-3 rounded-xl border border-line p-3"
          >
            <div className="grid gap-3 @xl:grid-cols-[10rem_8rem_1fr]">
              <Labeled label={t("Día")}>
                <input
                  type="date"
                  required
                  max={today()}
                  value={draft.day}
                  onChange={(event) => setDraft({ ...draft, day: event.target.value })}
                  className={FIELD}
                  {...field("day")}
                />
              </Labeled>
              <Labeled label={t("Cuánto")}>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder={t("2 h 30")}
                  value={draft.amount}
                  onChange={(event) => setDraft({ ...draft, amount: event.target.value })}
                  aria-describedby={`${ids}-how`}
                  className={FIELD}
                  {...field("minutes")}
                />
              </Labeled>
              <Labeled label={t("Clase de trabajo (opcional)")}>
                <input
                  type="text"
                  list={`${ids}-kinds`}
                  maxLength={80}
                  value={draft.kind}
                  onChange={(event) => setDraft({ ...draft, kind: event.target.value })}
                  className={FIELD}
                />
              </Labeled>
            </div>
            <datalist id={`${ids}-kinds`}>
              {KINDS.map((kind) => (
                <option key={kind} value={t(kind)} />
              ))}
            </datalist>
            <p id={`${ids}-how`} className="text-xs text-muted">
              {t("Por ejemplo: 2 h 30, 1,5 h, 90 min o 2:30. Un número solo son horas.")}
            </p>
            <Labeled label={t("Nota (opcional)")}>
              <input
                type="text"
                maxLength={2000}
                value={draft.note}
                onChange={(event) => setDraft({ ...draft, note: event.target.value })}
                className={FIELD}
              />
            </Labeled>
            {trouble ? (
              <p id={`${ids}-trouble`} role="alert" className="text-sm text-danger">
                {t(trouble.text)}
              </p>
            ) : null}
            <button type="submit" disabled={busy} className={`${PRIMARY} justify-self-start`}>
              {t("Apuntar")}
            </button>
          </form>
        ) : null}

        {proposed !== null ? (
          <div
            role="status"
            className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface p-3 text-sm"
          >
            <span className="min-w-40 flex-1">
              {t("¿Quedan {0}?", { 0: showMinutes(proposed) })}{" "}
              <span className="text-muted">
                {t("Lo apuntado no cambia el esfuerzo restante: confírmalo tú.")}
              </span>
            </span>
            <button
              type="button"
              onClick={() => {
                onRemaining(proposed);
                setProposed(null);
              }}
              className={PLAIN}
            >
              {t("Sí, quedan {0}", { 0: showMinutes(proposed) })}
            </button>
            <button type="button" onClick={() => setProposed(null)} className={PLAIN}>
              {t("No")}
            </button>
          </div>
        ) : null}

        {entries.length ? (
          <>
            <h3 className="text-sm text-muted">
              {read.everyone ? t("Horas apuntadas en el paquete") : t("Tus horas en el paquete")}
            </h3>
            <ul className={LIST}>
              {entries.map((one) => (
                <Row
                  key={one.id}
                  entry={one}
                  approves={read.approves}
                  picked={picked.has(one.id)}
                  onPick={(on) => {
                    const next = new Set(picked);
                    if (on) next.add(one.id);
                    else next.delete(one.id);
                    setPicked(next);
                  }}
                  onEdit={() => setEditing(one)}
                  onRemove={() => setRemoving(one)}
                />
              ))}
            </ul>
          </>
        ) : (
          <p className="text-sm text-muted">
            {read.everyone ? t("Nadie ha apuntado horas.") : t("No has apuntado horas aquí.")}
          </p>
        )}
        {later ? (
          <button
            type="button"
            onClick={() => setPages(pages + 1)}
            className={`${PLAIN} justify-self-start`}
          >
            {t("Ver más")}
          </button>
        ) : null}
        {deciding.length && may.manage ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted">
              {t("{0} elegidas", { 0: String(picked.size) })}
            </span>
            <button
              type="button"
              disabled={!picked.size}
              onClick={() => void decide(true)}
              className={PLAIN}
            >
              <Check className="size-4" />
              {t("Aprobar")}
            </button>
            <button
              type="button"
              disabled={!picked.size}
              onClick={() => void decide(false)}
              className={PLAIN}
            >
              <X className="size-4" />
              {t("Rechazar")}
            </button>
          </div>
        ) : null}
      </Section>
      {editing ? (
        <Correct
          entry={editing}
          onClose={() => setEditing(null)}
          onDone={async (next) => {
            setEditing(null);
            if (next) {
              warn(next.warning);
              offer(next.remaining);
            }
            await load();
          }}
        />
      ) : null}
      {removing ? (
        <Sure
          title={t("Quitar estas horas")}
          text={t("Se quitan {0} del {1}.", {
            0: showMinutes(removing.minutes),
            1: showDay(removing.day),
          })}
          action={t("Quitar")}
          onClose={() => setRemoving(null)}
          onYes={async () => {
            const answer = await timeRemove({
              data: { id: removing.id, version: removing.version },
            }).catch(() => null);
            if (answer?.ok) offer(answer.remaining);
            else toast(t(failed(answer).error), "danger");
            setRemoving(null);
            await load();
          }}
        />
      ) : null}
    </div>
  );
}

const pick = ({ kind, note }: Pick<Draft, "kind" | "note">) => ({ kind, note });

function Row({
  entry,
  approves,
  picked,
  onPick,
  onEdit,
  onRemove,
}: {
  entry: TimeEntry;
  approves: boolean;
  picked: boolean;
  onPick: (on: boolean) => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const what = `${showDay(entry.day)} · ${showMinutes(entry.minutes)}`;
  const state = approves || entry.state !== "open" ? t(STATE[entry.state]) : "";
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 pr-2 pl-3 text-sm">
      {entry.may.decide ? (
        <input
          type="checkbox"
          checked={picked}
          onChange={(event) => onPick(event.target.checked)}
          aria-label={t("Elegir {0}", { 0: what })}
          className="size-5 shrink-0"
        />
      ) : null}
      <div className="grid min-w-40 flex-1 gap-0.5">
        <span className="tabular-nums">
          {entry.name ? <span className="mr-2 font-medium">{entry.name}</span> : null}
          {what}
          {entry.kind ? <span className="text-muted"> · {entry.kind}</span> : null}
        </span>
        {entry.note ? (
          <span className="text-muted [overflow-wrap:anywhere]">{entry.note}</span>
        ) : null}
        {entry.corrected ? (
          <span className="text-xs text-muted">
            {t("Corregida por {0}: antes {1} del {2}", {
              0: entry.corrected.by,
              1: showMinutes(entry.corrected.minutes),
              2: showDay(entry.corrected.day),
            })}
          </span>
        ) : null}
      </div>
      {state ? <span className="text-xs text-muted">{state}</span> : null}
      {entry.may.change ? (
        <button
          type="button"
          onClick={onEdit}
          aria-label={t("Corregir {0}", { 0: what })}
          title={t("Corregir")}
          className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
        >
          <Pencil className="size-4" />
        </button>
      ) : null}
      {entry.may.remove ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={t("Quitar {0}", { 0: what })}
          title={t("Quitar")}
          className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
        >
          <Trash2 className="size-4" />
        </button>
      ) : null}
    </li>
  );
}

/** Correct one: its day, how long, what kind and its note. */
function Correct({
  entry,
  onClose,
  onDone,
}: {
  entry: TimeEntry;
  onClose: () => void;
  onDone: (next: { warning: Warning; remaining: Remaining } | null) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>({
    day: entry.day,
    amount: showMinutes(entry.minutes),
    kind: entry.kind,
    note: entry.note,
  });
  const [trouble, setTrouble] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ids = useId();
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const minutes = readHours(draft.amount);
    const fault = !draft.day ? "Elige el día." : hoursFault(minutes);
    if (fault) return setTrouble(fault);
    setBusy(true);
    const answer = await timeChange({
      data: {
        id: entry.id,
        version: entry.version,
        patch: { day: draft.day, minutes: minutes!, ...pick(draft) },
      },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) {
      const failure = failed(answer);
      // Changed by somebody else: shown as it is now.
      if (failure.code === "conflict") {
        toast(t(failure.error), "danger");
        return onDone(null);
      }
      return setTrouble(failure.error);
    }
    await onDone(answer);
  };
  const described = trouble ? { "aria-describedby": `${ids}-trouble` } : {};
  return (
    <Modal title={t("Corregir horas")} onClose={onClose}>
      <form onSubmit={(event) => void save(event)} className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Labeled label={t("Día")}>
            <input
              type="date"
              required
              max={today()}
              value={draft.day}
              onChange={(event) => setDraft({ ...draft, day: event.target.value })}
              className={FIELD}
              {...described}
            />
          </Labeled>
          <Labeled label={t("Cuánto")}>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={draft.amount}
              onChange={(event) => setDraft({ ...draft, amount: event.target.value })}
              className={FIELD}
              aria-invalid={trouble ? true : undefined}
              {...described}
            />
          </Labeled>
        </div>
        <Labeled label={t("Clase de trabajo (opcional)")}>
          <input
            type="text"
            maxLength={80}
            value={draft.kind}
            onChange={(event) => setDraft({ ...draft, kind: event.target.value })}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Nota (opcional)")}>
          <input
            type="text"
            maxLength={2000}
            value={draft.note}
            onChange={(event) => setDraft({ ...draft, note: event.target.value })}
            className={FIELD}
          />
        </Labeled>
        {entry.state === "approved" ? (
          <p className="text-sm text-muted">
            {t("Está aprobada: lo que tenía antes queda en su historial.")}
          </p>
        ) : null}
        {trouble ? (
          <p id={`${ids}-trouble`} role="alert" className="text-sm text-danger">
            {t(trouble)}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy} className={PRIMARY}>
            {t("Guardar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
