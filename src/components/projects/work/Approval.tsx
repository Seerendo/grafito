import { Check, Hourglass, X } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import { AREA, PLAIN, PRIMARY, showTime } from "@/app/projects/look";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { packageVote, packageWithdraw } from "@/server/packages.functions";
import type { ReadPackage } from "@/server/projects/package-parts";
import { Labeled } from "../parts";

/** A step that waits for others: who asked, who said what, and how many are still needed. */
export function Approval({ pkg, onChange }: { pkg: ReadPackage; onChange: () => void }) {
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const approval = pkg.approval;
  if (!approval) return null;
  const left = Math.max(0, approval.needs - approval.votes.filter((one) => one.approves).length);
  const act = async (call: () => Promise<{ ok: boolean; ended?: string | null }>) => {
    setBusy(true);
    const answer = await call().catch(() => null);
    setBusy(false);
    if (!answer?.ok) return toast(t(failed(answer).error), "danger");
    // Its last vote came when the step could no longer be taken.
    if (answer.ended === "void") toast(t("La aprobación que esperaba dejó de valer"), "danger");
    setNote("");
    onChange();
  };
  const vote = (approves: boolean) => {
    if (!approves && !note.trim()) return setError(t("Di por qué lo rechazas."));
    setError("");
    void act(() => packageVote({ data: { id: pkg.id, approvalId: approval.id, approves, note } }));
  };
  return (
    <section
      data-ui="work-approval"
      aria-busy={busy}
      className="mb-4 grid gap-3 rounded-xl border border-accent/40 bg-surface p-4 text-sm"
    >
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Hourglass aria-hidden="true" className="size-4 shrink-0 text-accent" />
        {t("Espera aprobación para «{0}»", { 0: t(approval.step) })}
      </h2>
      <p className="text-muted">
        {t("Lo pidió {0} el {1}.", {
          0: approval.askedBy || t("Alguien"),
          1: showTime(approval.askedAt),
        })}{" "}
        {left === 1 ? t("Falta una aprobación.") : t("Faltan {n} aprobaciones.", { n: left })}
      </p>
      {approval.votes.length ? (
        <ul className="grid gap-2">
          {approval.votes.map((one) => (
            <li key={`${one.name}-${one.at}`} className="grid gap-0.5">
              <span className="flex flex-wrap items-center gap-2">
                {one.approves ? (
                  <Check aria-hidden="true" className="size-4 text-green-600" />
                ) : (
                  <X aria-hidden="true" className="size-4 text-danger" />
                )}
                <span className="font-medium">{one.name}</span>
                <span className="text-muted">{one.approves ? t("Aprueba") : t("Rechaza")}</span>
              </span>
              {one.note ? (
                <p className="pl-6 whitespace-pre-wrap [overflow-wrap:anywhere]">{one.note}</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-xs text-muted">
        {t("Si cambia algo del paquete, habrá que pedirlo otra vez.")}
      </p>
      {approval.mayVote ? (
        <div className="grid gap-2">
          <Labeled label={t("Comentario (obligatorio para rechazar)")}>
            <textarea
              value={note}
              maxLength={50_000}
              onChange={(event) => setNote(event.target.value)}
              aria-invalid={error ? true : undefined}
              className={AREA}
            />
          </Labeled>
          {error ? (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => vote(true)} className={PRIMARY}>
              {t("Aprobar")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => vote(false)}
              className="h-11 rounded-md border border-danger/50 px-4 text-sm text-danger disabled:opacity-50"
            >
              {t("Rechazar")}
            </button>
          </div>
        </div>
      ) : null}
      {approval.mayWithdraw ? (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void act(() => packageWithdraw({ data: { id: pkg.id, partId: approval.id } }))
          }
          className={`${PLAIN} justify-self-start`}
        >
          {t("Retirar la petición")}
        </button>
      ) : null}
    </section>
  );
}
