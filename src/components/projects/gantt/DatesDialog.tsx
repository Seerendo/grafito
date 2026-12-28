import { X } from "lucide-react";
import { useId, useState, type ChangeEvent, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import type { LinkType } from "@/domain/projects/gantt";
import { linkText, linkTypeText } from "./text";
import type { GanttLink, GanttProposal, GanttRow } from "./types";

const TYPES: readonly LinkType[] = ["FS", "SS", "FF", "SF"];
const FIELD = "mt-1 h-11 w-full rounded-md border border-line bg-inset px-3 text-fg";
const BUTTON = "h-10 rounded-md border border-line px-3 text-sm hover:bg-elevated";

/** All that can be done by dragging, without dragging: dates, and what it depends on. */
export function DatesDialog({
  row,
  before,
  rows,
  byId,
  onPropose,
  onClose,
}: {
  row: GanttRow;
  /** The links that lead to it. */
  before: readonly GanttLink[];
  rows: readonly GanttRow[];
  byId: ReadonlyMap<string, GanttRow>;
  /** The answer: null, or why not. */
  onPropose: (proposal: GanttProposal) => Promise<string | null>;
  onClose: () => void;
}) {
  const auto = row.mode === "auto";
  const milestone = row.kind === "milestone";
  const [start, setStart] = useState((auto ? row.notBefore : row.start) ?? "");
  const [finish, setFinish] = useState(row.finish ?? "");
  const [error, setError] = useState<string | null>(null);
  /** It was asked once: from then on it is looked at as it is written. */
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const errorId = useId();

  const begins = auto ? row.start : start || row.start;
  const backwards =
    row.resizable && !milestone && !!finish && finish !== row.finish && !!begins && finish < begins;
  const said = tried && backwards ? t("El fin no puede ser anterior al comienzo.") : error;
  /** What was refused was what there was before. */
  const write = (put: (day: string) => void) => (event: ChangeEvent<HTMLInputElement>) => {
    put(event.target.value);
    setError(null);
  };

  const ask = async (proposal: GanttProposal) => {
    setBusy(true);
    setError(null);
    const refused = await onPropose(proposal);
    setBusy(false);
    setError(refused);
    return refused === null;
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const proposal: GanttProposal = { kind: "dates", id: row.id };
    if (row.movable && auto && start !== (row.notBefore ?? "")) proposal.notBefore = start || null;
    if (row.movable && !auto && start && start !== row.start) proposal.start = start;
    if (row.resizable && !milestone && finish && finish !== row.finish) proposal.finish = finish;
    if (!("notBefore" in proposal || proposal.start || proposal.finish)) return onClose();
    setTried(true);
    if (backwards) return;
    // Later than where it is, it will start on that day; earlier, that is for the plan to say.
    if (proposal.finish)
      proposal.since = [proposal.notBefore, row.start]
        .filter((day) => day)
        .sort()
        .at(-1)!;
    if (await ask(proposal)) onClose();
  };

  return (
    <Modal title={row.title} onClose={busy ? () => {} : onClose}>
      <form onSubmit={(event) => void save(event)} aria-describedby={said ? errorId : undefined}>
        {row.movable ? (
          <label className="block text-sm">
            <span className="text-muted">
              {auto ? t("No empezar antes de") : milestone ? t("Fecha") : t("Comienzo")}
            </span>
            <input
              type="date"
              autoFocus
              value={start}
              onChange={write(setStart)}
              className={FIELD}
            />
          </label>
        ) : null}
        {row.movable && auto ? (
          <p className="mt-1 text-xs text-muted">
            {t("Es automático: empieza en cuanto lo permiten sus predecesoras y esta fecha.")}
          </p>
        ) : null}
        {row.resizable && !milestone ? (
          <label className="mt-3 block text-sm">
            <span className="text-muted">{t("Fin")}</span>
            <input
              type="date"
              autoFocus={!row.movable}
              value={finish}
              aria-invalid={(tried && backwards) || undefined}
              onChange={write(setFinish)}
              className={FIELD}
            />
          </label>
        ) : null}
        {!row.movable && !row.resizable ? (
          <p className="text-sm text-muted">
            {t("Las fechas de este paquete no se cambian aquí.")}
          </p>
        ) : null}
        <p id={errorId} role="alert" className="mt-2 text-sm text-danger empty:hidden">
          {said}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className={BUTTON}>
            {t("Cancelar")}
          </button>
          {row.movable || row.resizable ? (
            <button
              type="submit"
              disabled={busy}
              className="h-10 rounded-md bg-accent px-3 text-sm text-accent-fg disabled:opacity-50"
            >
              {t("Guardar")}
            </button>
          ) : null}
        </div>
      </form>
      <Predecessors row={row} before={before} rows={rows} byId={byId} busy={busy} ask={ask} />
    </Modal>
  );
}

function Predecessors({
  row,
  before,
  rows,
  byId,
  busy,
  ask,
}: {
  row: GanttRow;
  before: readonly GanttLink[];
  rows: readonly GanttRow[];
  byId: ReadonlyMap<string, GanttRow>;
  busy: boolean;
  ask: (proposal: GanttProposal) => Promise<boolean>;
}) {
  const [words, setWords] = useState("");
  const [type, setType] = useState<LinkType>("FS");
  const [lag, setLag] = useState("0");
  const [unit, setUnit] = useState<GanttLink["lagUnit"]>("working");
  const asked = words.trim().toLocaleLowerCase();
  const found: GanttRow[] = [];
  if (asked)
    for (const other of rows) {
      if (other.id === row.id || before.some((link) => link.from === other.id)) continue;
      if (!`${other.code} ${other.title}`.toLocaleLowerCase().includes(asked)) continue;
      found.push(other);
      if (found.length === 6) break;
    }
  return (
    <section className="mt-5 border-t border-line pt-4">
      <h3 className="text-sm font-medium">{t("Predecesoras")}</h3>
      <ul className="mt-1">
        {before.map((link) => {
          const text = linkText(link, byId.get(link.from));
          return (
            <li key={link.id} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate" title={linkTypeText(link.type)}>
                {text} <span className="text-muted">{byId.get(link.from)?.title}</span>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void ask({ kind: "unlink", id: link.id })}
                aria-label={t("Quitar la dependencia {0}", { 0: text })}
                className="grid size-9 shrink-0 place-items-center text-muted hover:text-danger disabled:opacity-50"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </li>
          );
        })}
      </ul>
      <div className="mt-2 grid grid-cols-[1fr_5rem_8rem] gap-2">
        <Select
          label={t("Tipo de dependencia")}
          value={type}
          onChange={(value) => setType(value as LinkType)}
          className="col-span-3"
        >
          {TYPES.map((one) => (
            <option key={one} value={one}>
              {linkTypeText(one)}
            </option>
          ))}
        </Select>
        <input
          type="search"
          value={words}
          onChange={(event) => setWords(event.target.value)}
          placeholder={t("Buscar un paquete…")}
          aria-label={t("Buscar un paquete para depender de él")}
          className="h-11 min-w-0 rounded-md border border-line bg-inset px-3 text-sm text-fg"
        />
        <input
          type="number"
          step={1}
          value={lag}
          onChange={(event) => setLag(event.target.value)}
          aria-label={t("Días de espera, o de adelanto si son negativos")}
          className="h-11 min-w-0 rounded-md border border-line bg-inset px-2 text-sm text-fg"
        />
        <Select
          label={t("Cómo se cuentan los días")}
          value={unit}
          onChange={(value) => setUnit(value as GanttLink["lagUnit"])}
        >
          <option value="working">{t("laborables")}</option>
          <option value="calendar">{t("naturales")}</option>
        </Select>
      </div>
      <ul>
        {found.map((other) => (
          <li key={other.id}>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                const days = Math.trunc(Number(lag)) || 0;
                const link = { from: other.id, to: row.id, type, lag: days, lagUnit: unit };
                if (await ask({ kind: "link", ...link })) setWords("");
              }}
              className="w-full truncate rounded-md px-2 py-2 text-left text-sm hover:bg-elevated"
            >
              {t("Añadir {0}", { 0: `${other.code} ${other.title}` })}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
