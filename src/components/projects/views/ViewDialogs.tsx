import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import {
  choicesOf,
  DAYS_SAID,
  filterFields,
  knownOf,
  nameOfField,
  OP_SAYS,
  opsOf,
  says,
} from "@/app/projects/views";
import { failed, labelsOf } from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import { isDay, kindOf, type Condition, type Op, type ViewInput } from "@/domain/projects/query";
import type { WorkOptions } from "@/server/projects/query";
import type { SavedView } from "@/server/projects/views";
import { workViewSave } from "@/server/work-views.functions";
import { Labeled } from "../parts";

/** What a condition starts with when its field is chosen. */
function startOf(field: string, options: WorkOptions): Condition {
  const kind = kindOf(field, knownOf(options.fields)) ?? "text";
  const op = opsOf(kind)[0]!;
  const value = { choice: [], date: "today", number: 0, text: "", flag: true }[kind];
  return { field, op, value };
}

/** Conditions to be written, one in each line. */
export function ConditionList({
  list,
  options,
  one,
  onChange,
}: {
  list: Condition[];
  options: WorkOptions;
  one: boolean;
  onChange: (list: Condition[]) => void;
}) {
  const put = (index: number, next: Condition) =>
    onChange(list.map((item, at) => (at === index ? next : item)));
  return (
    <>
      <ul className="grid gap-3">
        {list.map((condition, index) => (
          <li
            key={index}
            className="grid items-start gap-2 rounded-lg border border-line p-3 sm:grid-cols-[1fr_10rem_1.5fr_auto]"
          >
            <Select
              label={t("Campo")}
              value={condition.field}
              onChange={(field) => put(index, startOf(field, options))}
              className="text-sm"
            >
              {filterFields(options, one).map((name) => (
                <option key={name} value={name}>
                  {nameOfField(name, options.fields)}
                </option>
              ))}
            </Select>
            <Select
              label={t("Condición")}
              value={condition.op}
              onChange={(op) => put(index, { ...condition, op: op as Op })}
              className="text-sm"
            >
              {opsOf(kindOf(condition.field, knownOf(options.fields)) ?? "text").map((op) => (
                <option key={op} value={op}>
                  {t(OP_SAYS[op])}
                </option>
              ))}
            </Select>
            {condition.op === "empty" || condition.op === "filled" ? (
              <span />
            ) : (
              <ValueField
                condition={condition}
                options={options}
                onChange={(value) => put(index, { ...condition, value })}
              />
            )}
            <button
              type="button"
              aria-label={t("Quitar condición")}
              title={t("Quitar condición")}
              onClick={() => onChange(list.filter((_, at) => at !== index))}
              className="grid size-11 place-items-center justify-self-end rounded-md text-muted hover:bg-elevated hover:text-fg"
            >
              <X className="size-4" />
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        disabled={list.length >= 15}
        onClick={() => onChange([...list, startOf("assigneeId", options)])}
        className={`${PLAIN} justify-self-start`}
      >
        <Plus className="size-4" />
        {t("Añadir condición")}
      </button>
    </>
  );
}

/** The conditions a package has to meet, all of them. */
export function FilterDialog({
  where,
  options,
  one,
  onClose,
  onDone,
}: {
  where: Condition[];
  options: WorkOptions;
  one: boolean;
  onClose: () => void;
  onDone: (where: Condition[]) => void;
}) {
  const [list, setList] = useState(() => (where.length ? where : [startOf("statusId", options)]));
  const form = useId();
  const save = (event: FormEvent) => {
    event.preventDefault();
    onDone(list.filter(says));
  };
  return (
    <Modal
      title={t("Filtros")}
      onClose={onClose}
      wide
      keepOpen
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button type="submit" form={form} className={PRIMARY}>
            {t("Aplicar")}
          </button>
        </div>
      }
    >
      <form id={form} onSubmit={save} data-ui="work-filters" className="grid gap-4">
        <p className="text-sm text-muted">{t("Se ven los paquetes que cumplen todos.")}</p>
        <ConditionList list={list} options={options} one={one} onChange={setList} />
      </form>
    </Modal>
  );
}

function ValueField({
  condition: { field, value },
  options,
  onChange,
}: {
  condition: Condition;
  options: WorkOptions;
  onChange: (value: Condition["value"]) => void;
}) {
  const kind = kindOf(field, knownOf(options.fields));
  const label = t("Valor");
  if (kind === "flag")
    return (
      <Select
        label={label}
        value={String(value)}
        onChange={(next) => onChange(next === "true")}
        className="text-sm"
      >
        <option value="true">{t("Sí")}</option>
        <option value="false">{t("No")}</option>
      </Select>
    );
  if (kind === "date") {
    const text = String(value);
    const written = isDay(text);
    return (
      <div className="grid gap-2">
        <Select
          label={label}
          value={written ? "day" : text}
          onChange={(next) =>
            onChange(next === "day" ? new Date().toISOString().slice(0, 10) : next)
          }
          className="text-sm"
        >
          {Object.entries(DAYS_SAID).map(([day, said]) => (
            <option key={day} value={day}>
              {t(said)}
            </option>
          ))}
          {/* One a saved view brought that is not among them. */}
          {!written && !DAYS_SAID[text] ? <option value={text}>{text}</option> : null}
          <option value="day">{t("Un día concreto")}</option>
        </Select>
        {written ? (
          <input
            type="date"
            aria-label={t("Día")}
            value={text}
            required
            onChange={(event) => event.target.value && onChange(event.target.value)}
            className={FIELD}
          />
        ) : null}
      </div>
    );
  }
  if (kind === "number")
    return (
      <input
        type="number"
        step="any"
        required
        aria-label={label}
        placeholder={field.endsWith("Minutes") ? t("En minutos") : undefined}
        defaultValue={String(value)}
        onChange={(event) => event.target.value !== "" && onChange(event.target.valueAsNumber)}
        className={FIELD}
      />
    );
  const choices = choicesOf(field, options);
  if (kind === "text" || !choices)
    return (
      <input
        aria-label={label}
        maxLength={200}
        defaultValue={Array.isArray(value) ? value.join(", ") : String(value)}
        placeholder={kind === "text" ? undefined : t("Separadas por comas")}
        onChange={(event) =>
          onChange(kind === "text" ? event.target.value : labelsOf(event.target.value))
        }
        className={FIELD}
      />
    );
  const picked = Array.isArray(value) ? value : [String(value)];
  const all = [{ id: "", name: t("Ninguno") }, ...choices];
  return (
    <div className="grid gap-2">
      <Select
        label={label}
        value="+"
        onChange={(id) => onChange([...picked, id === "-" ? "" : id])}
        className="text-sm"
      >
        <option value="+">{picked.length ? t("Añadir otro…") : t("Elegir…")}</option>
        {all
          .filter((one) => !picked.includes(one.id))
          .map((one) => (
            <option key={one.id} value={one.id || "-"}>
              {one.name}
            </option>
          ))}
      </Select>
      {picked.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {picked.map((id) => {
            const name = all.find((one) => one.id === id)?.name ?? t("Sin acceso");
            return (
              <li
                key={id}
                className="flex max-w-full items-center rounded-full bg-elevated pl-3 text-xs"
              >
                <span className="min-w-0 truncate">{name}</span>
                <button
                  type="button"
                  aria-label={t("Quitar {0}", { 0: name })}
                  onClick={() => onChange(picked.filter((one) => one !== id))}
                  className="grid size-9 shrink-0 place-items-center text-muted hover:text-fg"
                >
                  <X className="size-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

/** Without accents nor capitals, to find a field by its name. */
const plain = (text: string) => text.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Which columns there are, and in which order. */
export function ColumnsDialog({
  title = t("Columnas"),
  chosen,
  all,
  usual,
  fields,
  onClose,
  onDone,
}: {
  title?: string;
  chosen: string[];
  all: string[];
  /** Those there are before anybody chooses, to go back to them. */
  usual?: string[];
  fields: WorkOptions["fields"];
  onClose: () => void;
  onDone: (columns: string[]) => void;
}) {
  const [list, setList] = useState(() => chosen.filter((name) => all.includes(name)));
  const move = (index: number, by: number) =>
    setList((before) => {
      const next = [...before];
      const [item] = next.splice(index, 1);
      next.splice(index + by, 0, item!);
      return next;
    });
  const arrow =
    "grid size-11 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-30";
  const [looked, setLooked] = useState("");
  const shown = all.filter((name) => plain(nameOfField(name, fields)).includes(plain(looked)));
  return (
    <Modal
      title={title}
      onClose={onClose}
      wide
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          {usual ? (
            <button type="button" onClick={() => setList(usual)} className={`${PLAIN} mr-auto`}>
              {t("Volver a los de siempre")}
            </button>
          ) : null}
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button type="button" onClick={() => onDone(list)} className={PRIMARY}>
            {t("Aplicar")}
          </button>
        </div>
      }
    >
      <div data-ui="work-columns" className="@container">
        <div className="grid grid-cols-1 gap-4 @2xl:grid-cols-2">
          {/* All of them, always in the same place: marking one moves nothing. */}
          <fieldset className="grid min-w-0 content-start gap-2">
            <legend className="mb-2 text-sm text-muted">{t("Marca los que quieras ver")}</legend>
            <SearchField
              value={looked}
              onChange={setLooked}
              placeholder={t("Buscar un campo")}
              className="h-11"
            />
            <div
              data-ui="work-columns-all"
              className="h-[clamp(8.5rem,38dvh,24rem)] overflow-y-auto rounded-lg border border-line p-1"
            >
              {shown.map((name) => (
                <label
                  key={name}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 text-sm hover:bg-elevated"
                >
                  <input
                    type="checkbox"
                    checked={list.includes(name)}
                    disabled={name === "title"}
                    onChange={(event) => {
                      const on = event.target.checked;
                      setList((before) => [
                        ...before.filter((one) => one !== name),
                        ...(on ? [name] : []),
                      ]);
                    }}
                    className="size-4 accent-[var(--color-accent)]"
                  />
                  <span className="min-w-0 truncate">{nameOfField(name, fields)}</span>
                </label>
              ))}
              {shown.length ? null : (
                <p className="p-2 text-sm text-muted">{t("Ningún campo se llama así.")}</p>
              )}
            </div>
          </fieldset>
          <section aria-label={t("Su orden")} className="grid min-w-0 content-start gap-2">
            <h3 className="text-sm text-muted">{t("Su orden")}</h3>
            <ul className="h-[clamp(8.5rem,38dvh,24rem)] @2xl:h-[calc(clamp(8.5rem,38dvh,24rem)+3.25rem)] divide-y divide-line overflow-y-auto rounded-lg border border-line">
              {list.map((name, index) => {
                const said = nameOfField(name, fields);
                return (
                  <li key={name} className="flex items-center gap-1 pl-3 text-sm">
                    <span className="min-w-0 flex-1 truncate">{said}</span>
                    <button
                      type="button"
                      aria-label={t("Subir {0}", { 0: said })}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                      className={arrow}
                    >
                      <ArrowUp className="size-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("Bajar {0}", { 0: said })}
                      disabled={index === list.length - 1}
                      onClick={() => move(index, 1)}
                      className={arrow}
                    >
                      <ArrowDown className="size-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("Quitar {0}", { 0: said })}
                      disabled={name === "title"}
                      onClick={() => setList((before) => before.filter((one) => one !== name))}
                      className={arrow}
                    >
                      <X className="size-4" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      </div>
    </Modal>
  );
}

/** Keep the view with a name: over the one that is open, or as another. */
export function SaveDialog({
  view,
  projectId,
  manages,
  saved,
  title = t("Guardar vista"),
  onClose,
  onSaved,
}: {
  title?: string;
  view: Pick<ViewInput, "kind" | "query" | "layout">;
  projectId: string | null;
  manages: boolean;
  /** The one that is open, if it can be changed. */
  saved?: SavedView;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [name, setName] = useState("");
  // As another one, unless they say so: what others may be using is not written over by habit.
  const [over, setOver] = useState(false);
  const [mine, setMine] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const target = over ? saved : undefined;
    const answer = await workViewSave({
      data: {
        ...(target ? { id: target.id, version: target.version } : {}),
        projectId,
        mine: target?.mine ?? mine,
        view: { name, kind: view.kind, query: view.query, layout: view.layout },
      },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onSaved(answer.id);
    else setError(failed(answer).error);
  };
  return (
    <Modal title={title} onClose={onClose} keepOpen>
      <form onSubmit={(event) => void save(event)} data-ui="work-save-view" className="grid gap-4">
        <p className="text-sm text-muted">
          {t("Se guarda la pregunta, no lo que encuentra: cada persona ve solo lo que puede ver.")}
        </p>
        {saved ? (
          <Select
            label={t("Qué hacer")}
            value={over ? "over" : "new"}
            onChange={(value) => {
              setOver(value === "over");
              setName(value === "over" ? saved.name : "");
            }}
            className="text-sm"
          >
            <option value="new">{t("Guardar como otra")}</option>
            <option value="over">{t("Cambiar «{0}»", { 0: saved.name })}</option>
          </Select>
        ) : null}
        <Labeled label={t("Nombre")}>
          <input
            autoFocus
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        {projectId && manages && !(over && saved) ? (
          <Labeled label={t("Para quién")}>
            <Select value={mine ? "me" : "all"} onChange={(value) => setMine(value === "me")}>
              <option value="me">{t("Solo para mí")}</option>
              <option value="all">{t("Para todo el proyecto")}</option>
            </Select>
          </Labeled>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !name.trim()} className={PRIMARY}>
            {t("Guardar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
