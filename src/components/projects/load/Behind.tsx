import { TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { showDay } from "@/app/projects/look";
import { failed, showMinutes } from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { loadBehind } from "@/server/load.functions";
import type { LoadBehind, LoadMove, LoadScope, PersonLoad } from "@/server/projects/load";

export type Move = LoadMove & { version: number; ref: string; toName: string };

/** The packages behind a cell, or all those of a person; and what if somebody else did one. */
export function Behind({
  scope,
  person,
  period,
  moves,
  people,
  onMove,
  onOpen,
  onClose,
}: {
  scope: LoadScope;
  person: Pick<PersonLoad, "id" | "name">;
  period: { from: string; to: string } | null;
  moves: Move[];
  /** Who else could do it; nobody, and it is not offered. */
  people: Pick<PersonLoad, "id" | "name">[];
  onMove: (move: Move) => void;
  onOpen: (ref: string) => void;
  onClose: () => void;
}) {
  const [behind, setBehind] = useState<LoadBehind | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void loadBehind({
      data: {
        scope,
        personId: person.id,
        period,
        moves: moves.map(({ packageId, to }) => ({ packageId, to })),
      },
    })
      .catch(() => null)
      .then((answer) => {
        if (!live) return;
        if (answer?.ok) setBehind(answer.behind);
        else setError(failed(answer).error);
      });
    return () => {
      live = false;
    };
    // Asked once, for what was pressed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const others = people.filter((one) => one.id !== person.id);
  return (
    <Modal title={person.name} wide onClose={onClose}>
      <div data-ui="load-behind" className="grid gap-3 text-sm">
        <p className="text-muted">
          {period
            ? period.from === period.to
              ? showDay(period.from)
              : t("Del {0} al {1}", { 0: showDay(period.from), 1: showDay(period.to) })
            : t("Todo lo que tiene abierto")}
        </p>
        {error ? (
          <p role="alert" className="text-danger">
            {t(error)}
          </p>
        ) : !behind ? (
          <p role="status" className="text-muted">
            {t("Cargando…")}
          </p>
        ) : (
          <>
            {behind.items.length ? (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {behind.items.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
                  >
                    <button
                      type="button"
                      onClick={() => onOpen(item.ref)}
                      className="min-w-48 flex-1 text-left [overflow-wrap:anywhere] hover:underline"
                    >
                      <span className="mr-2 font-mono text-xs text-muted">{item.ref}</span>
                      {item.title}
                      <span className="block text-xs text-muted">
                        {item.projectName}
                        {item.finish ? ` · ${t("hasta el {0}", { 0: showDay(item.finish) })}` : ""}
                        {item.bySprint ? ` · ${t("fechas de su sprint")}` : ""}
                      </span>
                    </button>
                    {item.late ? (
                      <span className="flex items-center gap-1 text-xs text-danger">
                        <TriangleAlert aria-hidden="true" className="size-3.5" />
                        {t("Atrasado")}
                      </span>
                    ) : null}
                    <span className="tabular-nums">
                      {item.minutes === null ? t("Sin estimar") : showMinutes(item.minutes)}
                    </span>
                    {others.length ? (
                      <Select
                        label={t("¿Y si {0} lo hace…?", { 0: item.ref })}
                        value=""
                        onChange={(to) =>
                          to &&
                          onMove({
                            packageId: item.id,
                            version: item.version,
                            ref: item.ref,
                            to,
                            toName: others.find((one) => one.id === to)?.name ?? "",
                          })
                        }
                      >
                        <option value="">{t("¿Y si lo hace…?")}</option>
                        {others.map((one) => (
                          <option key={one.id} value={one.id}>
                            {one.name}
                          </option>
                        ))}
                      </Select>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted">{t("No hay ningún paquete que puedas ver aquí.")}</p>
            )}
            {behind.other ? (
              <p className="text-muted">
                {t("Y {0} de otro trabajo, que no se muestra.", { 0: showMinutes(behind.other) })}
              </p>
            ) : null}
          </>
        )}
      </div>
    </Modal>
  );
}
