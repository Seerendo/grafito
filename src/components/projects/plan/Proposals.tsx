import { ArrowRight, Sparkles } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY, showDay, showTime } from "@/app/projects/look";
import { useWorkNews } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import {
  proposalApply,
  proposalDiscard,
  proposalLook,
  proposalsRead,
} from "@/server/proposals.functions";
import type { Proposal, ProposalEffects, Shown } from "@/server/projects/proposals";
import { Moves } from "./Preview";

const FAILED = { ok: false as const, error: "No se pudo completar." };

/** What the assistants proposed for the plan, and nobody has decided yet. */
export function Proposals({ projectId, onDone }: { projectId: string; onDone: () => void }) {
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [open, setOpen] = useState<Proposal | null>(null);
  const load = useCallback(async () => {
    const answer = await proposalsRead({ data: { projectId } }).catch(() => null);
    setProposals(answer?.ok ? answer.proposals : []);
  }, [projectId]);
  useEffect(() => void load(), [load]);
  useWorkNews(
    (news) => news.projectId === projectId && news.packageId === null,
    () => void load(),
  );
  const waiting = proposals.filter((one) => one.state === "open");
  const decided = proposals.filter((one) => one.state !== "open");
  if (!proposals.length) return null;
  return (
    <section
      data-ui="proposals"
      className="grid gap-2 rounded-xl border border-line bg-surface p-4"
    >
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Sparkles aria-hidden="true" className="size-4" />
        {t("Propuestas")}
      </h2>
      <p className="text-sm text-muted">
        {t("Las hizo el asistente de alguien. No cambian nada hasta que una persona las aplica.")}
      </p>
      <ul className="divide-y divide-line">
        {waiting.map((one) => (
          <li key={one.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium [overflow-wrap:anywhere]">{one.title}</p>
              <p className="text-xs text-muted">
                {t("De {0}, el {1}", { 0: one.by, 1: showTime(one.at) })}
              </p>
            </div>
            <button type="button" onClick={() => setOpen(one)} className={PLAIN}>
              {t("Ver qué haría")}
            </button>
          </li>
        ))}
      </ul>
      {decided.length ? (
        <details>
          <summary className="cursor-pointer text-sm text-muted">
            {t("Decididas")} ({decided.length})
          </summary>
          <ul className="mt-1 grid gap-1 text-sm">
            {decided.map((one) => (
              <li key={one.id} className="[overflow-wrap:anywhere]">
                {one.title}{" "}
                <span className="text-muted">
                  {t(one.state === "applied" ? "La aplicó {0}" : "La descartó {0}", {
                    0: one.decidedBy,
                  })}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {open ? (
        <Look
          proposal={open}
          onClose={() => setOpen(null)}
          onDone={() => {
            setOpen(null);
            void load();
            onDone();
          }}
        />
      ) : null}
    </section>
  );
}

const FIELD: Record<string, string> = {
  typeId: "Tipo",
  parentId: "Dentro de",
  assigneeId: "Asignado",
  responsibleId: "Responsable",
  startDate: "Empieza",
  endDate: "Termina",
  deadline: "Fecha límite",
  durationDays: "Días de trabajo",
  estimatedMinutes: "Horas estimadas",
  lag: "Días después",
};
const DO: Record<Shown["do"], string> = { create: "Crear", change: "Cambiar", link: "Enlazar" };
const DAYS = new Set(["startDate", "endDate", "deadline"]);

function Look({
  proposal,
  onClose,
  onDone,
}: {
  proposal: Proposal;
  onClose: () => void;
  onDone: () => void;
}) {
  const [effects, setEffects] = useState<ProposalEffects | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const look = useCallback(async () => {
    const answer = await proposalLook({ data: { id: proposal.id } }).catch(() => FAILED);
    if (answer.ok) setEffects(answer.effects);
    else setError(answer.error);
  }, [proposal.id]);
  useEffect(() => void look(), [look]);
  const send = async (
    ask: () => Promise<{ ok: true } | { ok: false; error: string }>,
    said: string,
  ) => {
    setBusy(true);
    setError("");
    const answer = await ask().catch(() => FAILED);
    setBusy(false);
    if (answer.ok) {
      toast(t(said));
      return onDone();
    }
    setError(answer.error);
    await look();
  };
  const named = (one: { title: string | null; ref: string }) => (
    <>
      {one.ref ? <span className="mr-2 font-mono text-xs text-muted">{one.ref}</span> : null}
      {one.title ?? t("Algo que no puedes ver")}
    </>
  );
  const may = effects !== null && !effects.problem && effects.moves?.may !== false;
  return (
    <Modal title={proposal.title} onClose={onClose} wide>
      <div data-ui="proposal" className="grid gap-4 text-sm">
        <p className="text-muted">
          {t("De {0}, el {1}", { 0: proposal.by, 1: showTime(proposal.at) })}.{" "}
          {t("Todavía no se ha cambiado nada.")}
        </p>
        {proposal.reason ? (
          <p className="max-h-40 overflow-y-auto [overflow-wrap:anywhere] whitespace-pre-wrap">
            {proposal.reason}
          </p>
        ) : null}
        {!effects ? (
          error ? null : (
            <p className="text-muted">{t("Cargando…")}</p>
          )
        ) : (
          <>
            <ol className="max-h-80 divide-y divide-line overflow-y-auto rounded-xl border border-line">
              {effects.items.map((item, index) => (
                <li
                  key={index}
                  className={`grid gap-1 px-3 py-2 ${effects.problem?.at === index ? "bg-danger/10" : ""}`}
                >
                  <p className="[overflow-wrap:anywhere]">
                    <span className="mr-2 text-xs text-muted">{t(DO[item.do])}</span>
                    {named(item)}
                    {item.other ? (
                      <>
                        <span className="mx-2 text-muted">{t("espera a")}</span>
                        {named(item.other)}
                      </>
                    ) : null}
                  </p>
                  {item.sets.length ? (
                    <p className="flex flex-wrap gap-x-4 text-xs text-muted">
                      {item.sets.map(({ field, value }) => (
                        <span key={field}>
                          {t(FIELD[field] ?? field)}:{" "}
                          <span className="text-fg">
                            {(DAYS.has(field)
                              ? showDay(value || null)
                              : field === "typeId"
                                ? t(value)
                                : value) || t("Nada")}
                          </span>
                        </span>
                      ))}
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
            {effects.moves ? (
              <div className="grid gap-3">
                <h3 className="flex items-center gap-2 font-semibold">
                  <ArrowRight aria-hidden="true" className="size-4" />
                  {t("Además, el plan mueve")}
                </h3>
                <Moves preview={effects.moves} />
              </div>
            ) : null}
            {effects.problem ? (
              <p role="alert" className="text-danger">
                {effects.problem.at === null
                  ? t(effects.problem.message)
                  : t("No se puede aplicar, por el punto {0}: {1}", {
                      0: effects.problem.at + 1,
                      1: t(effects.problem.message),
                    })}
              </p>
            ) : null}
            {effects.moves?.may === false ? (
              <p role="status">
                {t(
                  "Mueve paquetes que no has tocado: solo puede aceptarlo quien dirige el proyecto.",
                )}
              </p>
            ) : null}
          </>
        )}
        {error ? (
          <p role="alert" className="text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void send(
                () => proposalDiscard({ data: { id: proposal.id } }),
                "Propuesta descartada.",
              )
            }
            className={PLAIN}
          >
            {t("Descartar")}
          </button>
          {may ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void send(
                  () => proposalApply({ data: { id: proposal.id, accept: effects.fingerprint } }),
                  "Propuesta aplicada.",
                )
              }
              className={PRIMARY}
            >
              {t("Aplicar todo")}
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
