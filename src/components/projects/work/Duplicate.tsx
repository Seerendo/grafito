import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, PLAIN, PRIMARY } from "@/app/projects/look";
import { failed, labelOf, useSecretCheck, type Failure } from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { packageDuplicate } from "@/server/packages.functions";
import type { ReadPackage } from "@/server/projects/package-parts";
import type { ListedPackage } from "@/server/projects/packages";
import { Labeled } from "../parts";
import { FindPackage } from "./PackageParts";

/** Closing an issue as the same as another one: the relation and the step go together. */
export function Duplicate({
  pkg,
  onClose,
  onDone,
}: {
  pkg: ReadPackage;
  onClose: () => void;
  onDone: (waiting: boolean) => void;
}) {
  const closing = pkg.steps.filter((step) => step.closes);
  const [other, setOther] = useState<ListedPackage | null>(null);
  const [transition, setTransition] = useState(closing[0]?.id ?? "");
  const [comment, setComment] = useState("");
  const [trouble, setTrouble] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const secret = useSecretCheck();
  const step = closing.find((one) => one.id === transition);
  const go = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !other || !step) return;
    if (!(await secret.check([comment], "send"))) return;
    setBusy(true);
    const answer = await packageDuplicate({
      data: { id: pkg.id, otherId: other.id, transition, version: pkg.version, comment },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onDone(answer.waiting);
    else setTrouble(failed(answer));
  };
  return (
    <Modal title={t("Es un duplicado de…")} onClose={onClose} keepOpen>
      <form onSubmit={(event) => void go(event)} data-ui="work-duplicate" className="grid gap-4">
        {other ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-line p-3 text-sm">
            <span className="font-mono text-xs text-muted">{other.ref}</span>
            <span className="min-w-32 flex-1 [overflow-wrap:anywhere]">{other.title}</span>
            <button type="button" onClick={() => setOther(null)} className={PLAIN}>
              {t("Cambiar")}
            </button>
          </div>
        ) : (
          <FindPackage
            label={t("Buscar el paquete por título o referencia")}
            not={pkg.id}
            onPick={setOther}
          />
        )}
        {closing.length > 1 ? (
          <Labeled label={t("Con qué paso se cierra")}>
            <Select value={transition} onChange={setTransition}>
              {closing.map((one) => (
                <option key={one.id} value={one.id}>
                  {t(one.name)}
                </option>
              ))}
            </Select>
          </Labeled>
        ) : null}
        {step?.approval ? (
          <p className="text-sm text-muted">{t("Otras personas tienen que aprobarlo.")}</p>
        ) : null}
        <Labeled label={step?.comment ? t("Comentario") : t("Comentario (opcional)")}>
          <textarea
            required={step?.comment}
            value={comment}
            maxLength={50_000}
            onChange={(event) => setComment(event.target.value)}
            className={AREA}
          />
        </Labeled>
        {trouble ? (
          <div role="alert" className="grid gap-1 text-sm">
            <p className="text-danger">{t(trouble.error)}</p>
            {trouble.fields.map((one) => (
              <p key={one.field + one.message} className="text-muted">
                {labelOf(one.field, pkg.form)}: {t(one.message, one.vars)}
              </p>
            ))}
          </div>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button
            type="submit"
            disabled={busy || !other || !step || (step.comment && !comment.trim())}
            className={PRIMARY}
          >
            {t("Marcar como duplicado")}
          </button>
        </div>
      </form>
      {secret.element}
    </Modal>
  );
}
