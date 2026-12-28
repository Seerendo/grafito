import { useEffect, useId, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN } from "@/app/projects/look";
import { packageProgress } from "@/server/progress.functions";
import type { PackageProgressRead } from "@/server/projects/progress";
import { Labeled } from "../parts";
import { Progress } from "../views/WorkTable";
import { Section } from "./PackageParts";

export type ProgressPatch = { progress?: number; weight?: number };

const whole = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : null);

/** How far it is; its weight, only where the project weighs them. `stamp` changes with the package. */
export function OwnProgress({
  packageId,
  stamp,
  onSave,
}: {
  packageId: string;
  stamp: number;
  onSave: (patch: ProgressPatch) => Promise<unknown>;
}) {
  const [read, setRead] = useState<PackageProgressRead | null>(null);
  useEffect(() => {
    let live = true;
    void packageProgress({ data: { packageId } })
      .catch(() => null)
      .then((answer) => live && answer?.ok && setRead(answer.progress));
    return () => {
      live = false;
    };
  }, [packageId, stamp]);
  return read ? <PackageProgress {...read} onChange={onSave} /> : null;
}

/**
 * A package's own progress and its weight. Finished, it counts as 100
 * and keeps what was written; open, it goes up to 99. It is written through the package's change.
 */
function PackageProgress({
  value,
  weight,
  method,
  inside,
  closed,
  may,
  onChange,
}: {
  method: PackageProgressRead["method"];
  /** With others inside: the mean of theirs. */
  inside: number | null;
  value: number;
  weight: number;
  closed: boolean;
  /** Whoever may change the package, while it is open. */
  may: boolean;
  /** Only what changed; the page writes it with its version. */
  onChange: (patch: ProgressPatch) => Promise<unknown> | void;
}) {
  const [progress, setProgress] = useState(String(value));
  const [heavy, setHeavy] = useState(String(weight));
  const [busy, setBusy] = useState(false);
  const hint = useId();
  useEffect(() => setProgress(String(value)), [value]);
  useEffect(() => setHeavy(String(weight)), [weight]);
  const writes = may && !closed;
  const shownProgress = whole(progress);
  const shownWeight = whole(heavy);
  const wrongProgress = shownProgress === null || shownProgress > 99;
  const wrongWeight = shownWeight === null || shownWeight > 10_000;
  const patch: ProgressPatch = {
    ...(shownProgress !== null && shownProgress !== value ? { progress: shownProgress } : {}),
    ...(shownWeight !== null && shownWeight !== weight ? { weight: shownWeight } : {}),
  };
  const dirty = Object.keys(patch).length > 0;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !dirty || wrongProgress || wrongWeight) return;
    setBusy(true);
    await Promise.resolve(onChange(patch)).catch(() => undefined);
    setBusy(false);
  };
  const weighs = method === "weighted";
  return (
    <Section title={t("Avance")}>
      {inside !== null ? (
        <div className="max-w-xs text-sm">
          <Progress percent={inside} own={false} />
        </div>
      ) : null}
      {writes && (inside === null || weighs) ? (
        <form onSubmit={(event) => void save(event)} className="grid gap-3">
          <div className="flex flex-wrap items-end gap-3">
            {inside === null ? (
              <Labeled label={t("Avance (%)")}>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={99}
                  step={1}
                  value={progress}
                  aria-invalid={wrongProgress || undefined}
                  aria-describedby={hint}
                  onChange={(event) => setProgress(event.target.value)}
                  className={`${FIELD} w-28`}
                />
              </Labeled>
            ) : null}
            {weighs ? (
              <Labeled label={t("Peso")}>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={10_000}
                  step={1}
                  value={heavy}
                  aria-invalid={wrongWeight || undefined}
                  onChange={(event) => setHeavy(event.target.value)}
                  className={`${FIELD} w-28`}
                />
              </Labeled>
            ) : null}
            <button
              type="submit"
              disabled={busy || !dirty || wrongProgress || wrongWeight}
              className={PLAIN}
            >
              {t("Guardar")}
            </button>
          </div>
          {wrongProgress ? (
            <p role="alert" className="text-sm text-danger">
              {t("Mientras no esté terminado, de 0 a 99.")}
            </p>
          ) : wrongWeight ? (
            <p role="alert" className="text-sm text-danger">
              {t("El peso va de 0 a 10 000.")}
            </p>
          ) : null}
        </form>
      ) : inside === null || closed || weighs ? (
        <p className="text-sm">
          {closed ? (
            <>
              {t("Cerrado: terminado cuenta como 100 %; cancelado, no cuenta.")}{" "}
              <span className="text-muted">{t("Se había escrito {0} %.", { 0: value })}</span>
            </>
          ) : (
            `${inside ?? value} %`
          )}
          {weighs ? (
            <span className="text-muted">
              {" · "}
              {t("peso {0}", { 0: weight })}
            </span>
          ) : null}
        </p>
      ) : null}
      <p id={hint} className="text-xs text-muted">
        {inside !== null
          ? t("Es la media de lo que tiene dentro.")
          : weighs
            ? t("El proyecto pondera el avance de cada paquete por su peso.")
            : t("Al terminarlo pasa a 100 %; el que lo contiene toma la media de los suyos.")}
      </p>
    </Section>
  );
}
