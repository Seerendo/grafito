import { X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import { QUIET } from "@/app/projects/setup";
import { failed, readMinutes, showMinutes } from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { deskSlaSave } from "@/server/desk.functions";
import type { Queue, readQueues } from "@/server/desk/queues";
import { Labeled } from "../parts";
import { Actions, Alert, Checks } from "../setup/Bits";

type Desk = Awaited<ReturnType<typeof readQueues>>;
type Row = { priorityId: string; first: string; solve: string };

const written = (minutes: number | null) => (minutes === null ? "" : showMinutes(minutes));

/** How long a queue may take, by priority, and in which states its clocks are stopped. */
export function SlaDialog({
  queue,
  desk,
  onClose,
  onDone,
}: {
  queue: Queue;
  desk: Desk;
  onClose: () => void;
  onDone: () => void;
}) {
  const [rows, setRows] = useState<Row[]>(() =>
    queue.sla.promises.length
      ? queue.sla.promises.map((one) => ({
          priorityId: one.priorityId ?? "",
          first: written(one.first),
          solve: written(one.solve),
        }))
      : [{ priorityId: "", first: "", solve: "" }],
  );
  const [pauses, setPauses] = useState<string[]>(queue.sla.pauses);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const of = (kind: string) => desk.choices.filter((one) => one.kind === kind);
  const free = ["", ...of("priority").map((one) => one.id)].filter(
    (id) => !rows.some((row) => row.priorityId === id),
  );
  const put = (at: number, change: Partial<Row>) =>
    setRows(rows.map((row, index) => (index === at ? { ...row, ...change } : row)));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const promises = rows
      .map((row) => ({
        priorityId: row.priorityId || null,
        first: readMinutes(row.first),
        solve: readMinutes(row.solve),
      }))
      .filter((row) => row.first !== null || row.solve !== null);
    // Neither what is not understood nor zero is a time to promise.
    if (
      promises.some(({ first, solve }) => [first, solve].some((one) => one !== null && !(one > 0)))
    )
      return setError(t("Escribe los tiempos como «4 h» o «30 min»."));
    setBusy(true);
    const answer = await deskSlaSave({ data: { queueId: queue.id, pauses, promises } }).catch(
      () => null,
    );
    setBusy(false);
    if (answer?.ok) onDone();
    else setError(failed(answer).error);
  };
  return (
    <Modal title={t("Plazos de {0}", { 0: queue.name })} onClose={onClose} keepOpen>
      <form data-ui="sla-form" onSubmit={(event) => void save(event)} className="grid gap-4">
        <p className="text-sm text-muted">
          {t(
            "Cuentan solo las horas de trabajo del calendario del proyecto: «8 h» es una jornada, no la mañana siguiente.",
          )}
        </p>
        {desk.hours ? null : (
          <Alert
            text={t("El proyecto no tiene calendario: los plazos no corren hasta que tenga uno.")}
          />
        )}
        <ul className="grid gap-4">
          {rows.map((row, at) => (
            <li key={row.priorityId} className="grid gap-3 rounded-lg border border-line p-3">
              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <Labeled label={t("Prioridad")}>
                    <Select
                      value={row.priorityId}
                      onChange={(priorityId) => put(at, { priorityId })}
                    >
                      {["", ...of("priority").map((one) => one.id)]
                        .filter((id) => id === row.priorityId || free.includes(id))
                        .map((id) => (
                          <option key={id} value={id}>
                            {id
                              ? t(of("priority").find((one) => one.id === id)!.name)
                              : rows.length > 1
                                ? t("Todas las demás")
                                : t("Todas")}
                          </option>
                        ))}
                    </Select>
                  </Labeled>
                </div>
                <button
                  type="button"
                  aria-label={t("Quitar este plazo")}
                  onClick={() => setRows(rows.filter((_, index) => index !== at))}
                  className={QUIET}
                >
                  <X className="size-4" />
                </button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {(["first", "solve"] as const).map((kind) => (
                  <Labeled
                    key={kind}
                    label={kind === "first" ? t("Primera respuesta en") : t("Resuelto en")}
                  >
                    <input
                      value={row[kind]}
                      maxLength={20}
                      placeholder={t("Sin plazo")}
                      onChange={(event) => put(at, { [kind]: event.target.value })}
                      className={FIELD}
                    />
                  </Labeled>
                ))}
              </div>
            </li>
          ))}
        </ul>
        {free.length ? (
          <button
            type="button"
            onClick={() => setRows([...rows, { priorityId: free[0]!, first: "", solve: "" }])}
            className={`${PLAIN} justify-self-start`}
          >
            {t("Añadir otra prioridad")}
          </button>
        ) : null}
        <Checks
          legend={t("El tiempo se para en estos estados")}
          options={of("status").map((one) => ({ id: one.id, label: t(one.name) }))}
          chosen={pauses}
          onChange={setPauses}
        />
        <p className="text-xs text-muted">
          {t(
            "Para avisar o pasar el ticket a otra persona cuando se acabe un plazo, haz una regla en Reglas.",
          )}
        </p>
        <Alert text={error} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy} className={PRIMARY}>
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}
