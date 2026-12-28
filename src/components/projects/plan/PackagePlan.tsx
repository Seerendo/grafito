import { Plus, X } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, showDay } from "@/app/projects/look";
import { DAYS, hasNaN, NOT_NUMBER, optionsOf, patchOf, valueOf } from "@/app/projects/package-form";
import { lagText, LINK_LABEL } from "@/app/projects/plan";
import { fieldLabel, isLocked, type Failure } from "@/app/projects/work";
import { Select } from "@/components/ui/Select";
import type { DependencyType } from "@/domain/projects/schedule";
import type { ReadPackage } from "@/server/projects/package-parts";
import type { PackagePatch } from "@/server/projects/packages";
import { Dot, Labeled } from "../parts";
import { FindPackage, Section } from "../work/PackageParts";
import { Control } from "../work/StepDialog";
import { NearLine } from "./NearLine";
import { usePlanChange } from "./use-plan-change";

const LIST = "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface";
const none = { form: null, people: [] };

/** When a package is done: how long it is, what it waits for and what happened. */
export function PackagePlan({
  pkg,
  onOpen,
  onChange,
  onTrouble,
}: {
  pkg: ReadPackage;
  onOpen: (ref: string) => void;
  onChange: () => void;
  onTrouble: (failure: Failure | null) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [type, setType] = useState<DependencyType>("FS");
  const [lag, setLag] = useState("0");
  const [unit, setUnit] = useState<"working" | "calendar">("working");
  const { change, busy, element } = usePlanChange(onChange);
  const parent = pkg.datesFrom === "inside";
  const milestone = pkg.planning === "milestone";
  const auto = pkg.scheduleMode === "auto";
  const effort = pkg.durationFrom === "effort";
  const shown = parent
    ? []
    : [
        "scheduleMode",
        ...(auto && !milestone
          ? ["durationFrom", effort ? "allocationPercent" : "durationDays"]
          : []),
        ...(auto ? ["notBefore"] : []),
        ...(milestone
          ? ["actualEnd"]
          : ["estimatedMinutes", "remainingMinutes", "actualStart", "actualEnd"]),
      ];
  const save = async (patch: PackagePatch) => {
    onTrouble(null);
    if (hasNaN(patch))
      return onTrouble({
        ok: false,
        code: "refused",
        error: NOT_NUMBER,
        fields: [],
      });
    const item = { id: pkg.id, version: pkg.version, patch };
    onTrouble(await change({ projectId: pkg.projectId, items: [item] }));
  };
  const link = async (from: string) => {
    onTrouble(null);
    const made = { from, to: pkg.id, type, lag: Math.trunc(Number(lag)) || 0, lagUnit: unit };
    const failure = await change({ projectId: pkg.projectId, link: [made] });
    onTrouble(failure);
    if (!failure) setAdding(false);
  };
  const sides = [
    { title: t("Espera a"), links: pkg.dependencies.filter((one) => !one.back) },
    { title: t("Lo esperan"), links: pkg.dependencies.filter((one) => one.back) },
  ].filter((side) => side.links.length);
  const says = (field: string) => {
    const value = valueOf(pkg, field);
    if (DAYS.has(field)) return showDay(value) || "—";
    return optionsOf(field, none)?.find((one) => one.id === value)?.name ?? (value || "—");
  };
  return (
    <div data-ui="work-plan">
      <Section
        title={t("Planificación")}
        action={
          pkg.may.change && !adding ? (
            <button type="button" onClick={() => setAdding(true)} className={PLAIN}>
              <Plus className="size-4" />
              {t("Añadir dependencia")}
            </button>
          ) : null
        }
      >
        {parent ? (
          <p className="text-sm text-muted">{t("Sus fechas son las de lo que tiene dentro.")}</p>
        ) : null}
        {shown.length ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3">
            {shown.map((field) =>
              pkg.may.change && !isLocked(pkg, field) ? (
                <Control
                  key={field}
                  field={field}
                  label={t(fieldLabel(field))}
                  value={valueOf(pkg, field)}
                  lists={none}
                  lazy
                  onChange={(value) => void save(patchOf(field, value))}
                />
              ) : (
                <dl key={field} className="grid content-start gap-1.5 text-sm">
                  <dt className="text-muted">{t(fieldLabel(field))}</dt>
                  <dd>{says(field)}</dd>
                </dl>
              ),
            )}
          </div>
        ) : null}
        <NearLine pkg={pkg} onOpen={onOpen} />
        {sides.map((side) => (
          <div key={side.title} className="grid gap-1">
            <h3 className="text-sm text-muted">{side.title}</h3>
            <ul className={LIST}>
              {side.links.map((one) => (
                <li key={one.id} className="flex flex-wrap items-center gap-x-3 pr-2 pl-3 text-sm">
                  <button
                    type="button"
                    onClick={() => onOpen(one.other.ref)}
                    className="grid min-h-11 min-w-40 flex-1 gap-0.5 py-2 text-left hover:underline"
                  >
                    <span className="[overflow-wrap:anywhere]">
                      <span className="mr-2 font-mono text-xs text-muted">{one.other.ref}</span>
                      {one.other.title}
                    </span>
                    <span className="text-xs text-muted">
                      {[t(LINK_LABEL[one.type]), lagText(one.lag, one.lagUnit)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </button>
                  <Dot tag={one.other.status} />
                  {pkg.may.change ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        // It belongs to the project of the one that waits.
                        const projectId = one.back ? one.other.projectId : pkg.projectId;
                        void change({ projectId, unlink: [one.id] }).then(onTrouble);
                      }}
                      aria-label={t("Quitar la dependencia con {0}", { 0: one.other.ref })}
                      title={t("Quitar la dependencia con {0}", { 0: one.other.ref })}
                      className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
                    >
                      <X className="size-4" />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ))}
        {adding ? (
          <div className="grid gap-3 rounded-xl border border-line p-3">
            <div className="grid gap-3 @3xl:grid-cols-[1fr_6rem_10rem]">
              <Labeled label={t("Este paquete")}>
                <Select value={type} onChange={(value) => setType(value as DependencyType)}>
                  {Object.entries(LINK_LABEL).map(([value, label]) => (
                    <option key={value} value={value}>
                      {t(label)}
                    </option>
                  ))}
                </Select>
              </Labeled>
              <Labeled label={t("Días después")}>
                <input
                  type="number"
                  min={-366}
                  max={366}
                  step={1}
                  value={lag}
                  onChange={(event) => setLag(event.target.value)}
                  className={FIELD}
                />
              </Labeled>
              <Labeled label={t("Contados en")}>
                <Select value={unit} onChange={(value) => setUnit(value as typeof unit)}>
                  <option value="working">{t("Días laborables")}</option>
                  <option value="calendar">{t("Días naturales")}</option>
                </Select>
              </Labeled>
            </div>
            <FindPackage
              label={t("Buscar el paquete por título o referencia")}
              not={pkg.id}
              onPick={(other) => void link(other.id)}
            />
            <button
              type="button"
              onClick={() => setAdding(false)}
              className={`${PLAIN} justify-self-start`}
            >
              {t("Cancelar")}
            </button>
          </div>
        ) : null}
      </Section>
      {element}
    </div>
  );
}
