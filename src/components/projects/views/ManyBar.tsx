import { X } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import { patchOf } from "@/app/projects/package-form";
import { choicesOf, nameOfField } from "@/app/projects/views";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import type { FoundPackage, WorkOptions } from "@/server/projects/query";
import { workMany } from "@/server/work-views.functions";

const WHAT = [
  "statusId",
  "typeId",
  "assigneeId",
  "responsibleId",
  "priorityId",
  "startDate",
  "endDate",
  "deadline",
];
const NEEDED = new Set(["statusId", "typeId"]);

/** Change the same of several packages. Each one is asked for on its own, and what fails is said. */
export function ManyBar({
  items,
  options,
  onClear,
  onDone,
}: {
  items: FoundPackage[];
  options: WorkOptions;
  onClear: () => void;
  onDone: () => void;
}) {
  const [what, setWhat] = useState("statusId");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ done: number; list: [string, string][] } | null>(null);
  const list = choicesOf(what, options)
    ?.filter((one) => what !== "typeId" || !options.notMade.includes(one.id))
    .map((one) => (one.id === "me" ? { id: options.me, name: one.name } : one));
  const go = async () => {
    setBusy(true);
    const answer = await workMany({
      data: {
        items: items.slice(0, 200).map(({ id, version }) => ({ id, version })),
        ...(what === "statusId" ? { status: value } : { patch: patchOf(what, value) }),
      },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return toast(t(failed(answer).error), "danger");
    const refs = new Map(items.map((item) => [item.id, `${item.ref} ${item.title}`]));
    if (answer.refused.length)
      setRefused({
        done: answer.done,
        list: answer.refused.map((one) => [refs.get(one.id) ?? "", one.error]),
      });
    else {
      toast(t("Cambiados: {0}", { 0: answer.done }));
      onDone();
    }
  };
  return (
    <div
      role="region"
      aria-label={t("Cambiar los elegidos")}
      data-ui="work-many"
      className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface p-2 text-sm"
    >
      <span role="status" className="px-2 tabular-nums">
        {t("Elegidos: {0}", { 0: items.length })}
      </span>
      <Select
        label={t("Qué cambiar")}
        value={what}
        onChange={(next) => {
          setWhat(next);
          setValue("");
        }}
        className="w-40"
      >
        {WHAT.map((name) => (
          <option key={name} value={name}>
            {nameOfField(name, options.fields)}
          </option>
        ))}
      </Select>
      {list ? (
        <Select label={t("Valor")} value={value} onChange={setValue} className="w-44">
          <option value="">{NEEDED.has(what) ? t("Elegir…") : t("Ninguno")}</option>
          {list.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </Select>
      ) : (
        <input
          type="date"
          aria-label={t("Valor")}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          className={`${FIELD} max-w-44`}
        />
      )}
      <button
        type="button"
        disabled={busy || (NEEDED.has(what) && !value)}
        onClick={() => void go()}
        className={PRIMARY}
      >
        {t("Cambiar")}
      </button>
      <button
        type="button"
        aria-label={t("Dejar de elegir")}
        title={t("Dejar de elegir")}
        onClick={onClear}
        className="ml-auto grid size-11 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
      >
        <X className="size-4" />
      </button>
      {refused ? (
        <Modal title={t("Algunos no se pudieron cambiar")} onClose={onDone}>
          <p className="text-sm text-muted">
            {t("Cambiados: {0}", { 0: refused.done })} ·{" "}
            {t("Sin cambiar: {0}", { 0: refused.list.length })}
          </p>
          <ul className="mt-3 grid gap-2 text-sm">
            {refused.list.map(([ref, why]) => (
              <li key={ref} className="rounded-lg border border-line p-3">
                <span className="font-medium [overflow-wrap:anywhere]">{ref}</span>
                <span className="block text-muted">{t(why)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex justify-end">
            <button type="button" onClick={onDone} className={PLAIN}>
              {t("Cerrar")}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
