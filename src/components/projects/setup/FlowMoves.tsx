import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY } from "@/app/projects/look";
import { faultsOf, QUIET, SECTION } from "@/app/projects/setup";
import { failed, type Failure } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import type { FlowUse } from "@/server/projects/flows";
import { flowBehind, flowMove } from "@/server/work-setup.functions";
import { Labeled } from "../parts";
import { Actions, Alert, Faults } from "./Bits";

const keyOf = (use: FlowUse) => `${use.projectId}\n${use.typeId}`;
const movedText = (moved: number) =>
  moved === 1
    ? t("Hecho: 1 paquete cambió de estado.")
    : t("Hecho: {0} paquetes cambiaron de estado.", { 0: moved });

/**
 * The types of projects that are behind the last version of their flow, and taking them there.
 * With a project, only its own; without one, all those that whoever looks manages.
 */
export function FlowMoves({
  projectId,
  statusName,
  locked = false,
}: {
  projectId?: string;
  statusName: (id: string) => string;
  locked?: boolean;
}) {
  const [uses, setUses] = useState<FlowUse[] | null>(null);
  const [error, setError] = useState("");
  const [moving, setMoving] = useState<FlowUse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failedOnes, setFailedOnes] = useState<{ use: FlowUse; error: string }[]>([]);
  const load = useCallback(async () => {
    const answer = await flowBehind({ data: projectId ? { projectId } : {} }).catch(() => null);
    if (answer?.ok) setUses(answer.uses);
    setError(answer?.ok ? "" : failed(answer).error);
  }, [projectId]);
  useEffect(() => {
    void load();
  }, [load]);

  const move = async (use: FlowUse, map: Record<string, string>) => {
    const answer = await flowMove({
      data: {
        projectId: use.projectId,
        typeId: use.typeId,
        flowId: use.next.flowId,
        number: use.next.number,
        map,
      },
    }).catch(() => null);
    return answer?.ok ? { moved: answer.moved } : failed(answer);
  };
  const one = async (use: FlowUse) => {
    if (use.lost.length) return setMoving(use);
    setBusy(keyOf(use));
    const answer = await move(use, {});
    setBusy(null);
    if ("moved" in answer) toast(movedText(answer.moved));
    else toast(t(answer.error), "danger");
    await load();
  };
  // One by one: each project goes alone, and one that fails stays as it was.
  const all = async () => {
    setBusy("all");
    const wrong: { use: FlowUse; error: string }[] = [];
    let done = 0;
    for (const use of (uses ?? []).filter((item) => !item.lost.length)) {
      const answer = await move(use, {});
      if ("moved" in answer) done += 1;
      else wrong.push({ use, error: answer.error });
    }
    setBusy(null);
    setFailedOnes(wrong);
    toast(
      wrong.length
        ? t("Pasados: {0}. No se pudieron pasar: {1}.", { 0: done, 1: wrong.length })
        : t("Pasados: {0}.", { 0: done }),
      wrong.length ? "danger" : undefined,
    );
    await load();
  };

  const easy = (uses ?? []).filter((use) => !use.lost.length).length;
  return (
    <section data-ui="flow-moves" className={SECTION}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-base font-semibold">{t("Versiones de los flujos")}</h2>
        {!projectId && easy > 1 ? (
          <button
            type="button"
            disabled={busy !== null || locked}
            onClick={() => void all()}
            className={PLAIN}
          >
            {busy === "all" ? t("Pasando…") : t("Pasar todos los que no pierden estados")}
          </button>
        ) : null}
      </div>
      {error ? (
        <Alert text={error} />
      ) : !uses ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : uses.length === 0 ? (
        <p className="text-sm text-muted">{t("Todo va con la última versión de su flujo.")}</p>
      ) : (
        <ul className="divide-y divide-line">
          {uses.map((use) => (
            <li
              key={keyOf(use)}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
            >
              <div className="min-w-0 flex-1 basis-48">
                <p className="[overflow-wrap:anywhere]">
                  {projectId
                    ? t(use.typeName)
                    : t("{0} en {1}", { 0: t(use.typeName), 1: use.projectName })}
                </p>
                <p className="text-xs text-faint">
                  {use.flowId === use.next.flowId
                    ? t("Va con la versión {0} de {1}.", { 0: use.number, 1: use.next.name })
                    : t("Su tipo usa ahora el flujo {0}.", { 0: use.next.name })}
                </p>
                {use.lost.length ? (
                  <p className="text-xs text-faint">
                    {t("Hay que decir a dónde van algunos estados.")}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                disabled={busy !== null || locked}
                onClick={() => void one(use)}
                className={QUIET}
              >
                {busy === keyOf(use)
                  ? t("Pasando…")
                  : t("Pasar a la versión {0}", { 0: use.next.number })}
              </button>
            </li>
          ))}
        </ul>
      )}
      {failedOnes.length ? (
        <ul role="alert" className="grid gap-1 text-sm text-danger">
          {failedOnes.map(({ use, error: why }) => (
            <li key={keyOf(use)}>
              {t("{0} en {1}: {2}", { 0: t(use.typeName), 1: use.projectName, 2: t(why) })}
            </li>
          ))}
        </ul>
      ) : null}
      {moving ? (
        <MoveDialog
          use={moving}
          statusName={statusName}
          move={(map) => move(moving, map)}
          onClose={() => setMoving(null)}
          onDone={async (moved) => {
            setMoving(null);
            toast(movedText(moved));
            await load();
          }}
        />
      ) : null}
    </section>
  );
}

/** Where the packages of each state that the new version does not have go. */
function MoveDialog({
  use,
  statusName,
  move,
  onClose,
  onDone,
}: {
  use: FlowUse;
  statusName: (id: string) => string;
  move: (map: Record<string, string>) => Promise<{ moved: number } | Failure>;
  onClose: () => void;
  onDone: (moved: number) => Promise<void>;
}) {
  // None is chosen beforehand: what was closed would be opened again without anybody meaning to.
  const [map, setMap] = useState<Record<string, string>>({});
  const ready = use.lost.every((one) => map[one.status]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const submit = async () => {
    setBusy(true);
    const answer = await move(map);
    setBusy(false);
    if ("moved" in answer) await onDone(answer.moved);
    else setFailure(answer);
  };
  return (
    <Modal title={t("Pasar a la versión {0}", { 0: use.next.number })} onClose={onClose} keepOpen>
      <div className="grid gap-3">
        <p className="text-sm text-muted">
          {t("La versión nueva no tiene estos estados. Elige a cuál pasan sus paquetes.")}
        </p>
        {use.lost.map((lost) => (
          <div key={lost.status} className="grid gap-1">
            <Labeled
              label={
                lost.count === 1
                  ? t("{0} (1 paquete)", { 0: statusName(lost.status) })
                  : t("{0} ({1} paquetes)", { 0: statusName(lost.status), 1: lost.count })
              }
            >
              <Select
                value={map[lost.status] ?? ""}
                onChange={(to) => setMap({ ...map, [lost.status]: to })}
              >
                <option value="">{t("Elige un estado")}</option>
                {use.statuses.map((status) => (
                  <option key={status} value={status}>
                    {statusName(status)}
                  </option>
                ))}
              </Select>
            </Labeled>
            <Faults faults={faultsOf(failure, `status:${lost.status}`)} />
          </div>
        ))}
        <Alert text={failure?.error ?? ""} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button
            type="button"
            disabled={busy || !ready}
            onClick={() => void submit()}
            className={PRIMARY}
          >
            {busy ? t("Pasando…") : t("Pasar")}
          </button>
        </Actions>
      </div>
    </Modal>
  );
}
