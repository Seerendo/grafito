import { Filter } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PLAIN } from "@/app/projects/look";
import { asking, nameOfPart, partsFor, PRESETS } from "@/app/projects/report";
import {
  chipsOf,
  CLOSED,
  closedIn,
  columnFields,
  nameOfField,
  sayCondition,
  withClosed,
  type Closed,
} from "@/app/projects/views";
import { Select } from "@/components/ui/Select";
import { ZOOMS, type GanttZoom } from "@/domain/projects/gantt";
import { GANTT_FACTS, type PaperBlock } from "@/domain/projects/query";
import { baselineList } from "@/server/baselines.functions";
import type { Baseline } from "@/server/projects/baselines";
import type { WorkOptions } from "@/server/projects/query";
import type { SavedView } from "@/server/projects/views";
import { workViews } from "@/server/work-views.functions";
import { zoomText } from "../gantt/text";
import { Labeled } from "../parts";
import { ColumnsDialog, FilterDialog } from "../views/ViewDialogs";

type Of<Kind extends PaperBlock["kind"]> = Extract<PaperBlock, { kind: Kind }>;
const FACT_NAME: Record<(typeof GANTT_FACTS)[number], string> = {
  start: "Comienzo",
  finish: "Fin",
  days: "Días",
  progress: "Avance",
};

/** What one part of a report on paper shows, and on which sheet. */
export function BlockSetup({
  block,
  kindName,
  projectId,
  options,
  onChange,
}: {
  block: PaperBlock;
  kindName: string;
  projectId: string;
  options: WorkOptions;
  onChange: (block: PaperBlock) => void;
}) {
  return (
    <>
      <Labeled label={t("Título")}>
        <input
          maxLength={200}
          value={block.title}
          placeholder={block.kind === "text" ? t("Sin título") : kindName}
          onChange={(event) => onChange({ ...block, title: event.target.value })}
          className={FIELD}
        />
      </Labeled>
      {block.kind === "text" ? (
        <Labeled label={t("Texto")}>
          <textarea
            maxLength={4000}
            value={block.text}
            onChange={(event) => onChange({ ...block, text: event.target.value })}
            className={AREA}
          />
        </Labeled>
      ) : block.kind === "progress" ? (
        <Check
          label={t("Cuántos paquetes hay en cada estado")}
          on={block.states}
          onChange={(states) => onChange({ ...block, states })}
        />
      ) : block.kind === "gantt" ? (
        <OfGantt block={block} projectId={projectId} onChange={onChange} />
      ) : block.kind === "table" ? (
        <OfTable block={block} projectId={projectId} options={options} onChange={onChange} />
      ) : null}
      <Labeled label={t("Hojas")}>
        <Select
          value={block.turn}
          onChange={(turn) => onChange({ ...block, turn: turn as PaperBlock["turn"] })}
          className="text-sm"
        >
          <option value="same">{t("Como el informe")}</option>
          <option value="portrait">{t("Vertical")}</option>
          <option value="landscape">{t("Horizontal")}</option>
        </Select>
      </Labeled>
      <Check
        label={t("Empezar en una hoja nueva")}
        on={block.fresh}
        onChange={(fresh) => onChange({ ...block, fresh })}
      />
    </>
  );
}

function Check({
  label,
  on,
  onChange,
}: {
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 items-center gap-3 text-sm">
      <input
        type="checkbox"
        checked={on}
        onChange={(event) => onChange(event.target.checked)}
        className="size-5 shrink-0 accent-accent"
      />
      <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
    </label>
  );
}

function OfGantt({
  block,
  projectId,
  onChange,
}: {
  block: Of<"gantt">;
  projectId: string;
  onChange: (block: PaperBlock) => void;
}) {
  const [baselines, setBaselines] = useState<Baseline[]>([]);
  useEffect(() => {
    let live = true;
    void baselineList({ data: { projectId } })
      .catch(() => null)
      .then((answer) => live && answer?.ok && setBaselines(answer.baselines));
    return () => {
      live = false;
    };
  }, [projectId]);
  return (
    <>
      <Labeled label={t("Escala de tiempo")}>
        <Select
          value={block.time}
          onChange={(time) => onChange({ ...block, time: time as GanttZoom | "fit" })}
          className="text-sm"
        >
          <option value="fit">{t("Todo a lo ancho de una hoja")}</option>
          {ZOOMS.map((zoom) => (
            <option key={zoom} value={zoom}>
              {t("{0}, en las hojas que haga falta", { 0: zoomText(zoom) })}
            </option>
          ))}
        </Select>
      </Labeled>
      {baselines.length ? (
        <Labeled label={t("Línea base")}>
          <Select
            value={baselines.some((one) => one.id === block.baseline) ? block.baseline : ""}
            onChange={(baseline) => onChange({ ...block, baseline })}
            className="text-sm"
          >
            <option value="">{t("Ninguna")}</option>
            {baselines.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </Select>
        </Labeled>
      ) : null}
      <fieldset className="grid">
        <legend className="text-sm font-medium">{t("Columnas")}</legend>
        <div className="grid grid-cols-2 gap-x-3">
          {GANTT_FACTS.map((fact) => (
            <Check
              key={fact}
              label={t(FACT_NAME[fact])}
              on={block.facts.includes(fact)}
              onChange={(on) =>
                onChange({
                  ...block,
                  facts: GANTT_FACTS.filter((one) =>
                    one === fact ? on : block.facts.includes(one),
                  ),
                })
              }
            />
          ))}
        </div>
      </fieldset>
      <Check
        label={t("Con lo que ya está terminado")}
        on={block.done}
        onChange={(done) => onChange({ ...block, done })}
      />
      <Check
        label={t("Flechas de las dependencias")}
        on={block.links}
        onChange={(links) => onChange({ ...block, links })}
      />
    </>
  );
}

function OfTable({
  block,
  projectId,
  options,
  onChange,
}: {
  block: Of<"table">;
  projectId: string;
  options: WorkOptions;
  onChange: (block: PaperBlock) => void;
}) {
  const [dialog, setDialog] = useState<"filters" | "fields" | null>(null);
  const [saved, setSaved] = useState<SavedView[]>([]);
  useEffect(() => {
    let live = true;
    void workViews({ data: { projectId } })
      .catch(() => null)
      .then((answer) => {
        if (live && answer?.ok) setSaved(answer.views.filter((one) => one.layout.report));
      });
    return () => {
      live = false;
    };
  }, [projectId]);
  const { query, report } = block;
  const { fields } = options;
  const list = report.form === "list";
  const chips = chipsOf(query);
  const parts = partsFor(options, true, true);
  const same = (asks: { report: unknown }) =>
    JSON.stringify(asks.report) === JSON.stringify(report);
  const chosen =
    saved.find((one) => same({ report: one.layout.report }))?.id ??
    PRESETS.find((one) => same(one.asks))?.id ??
    "";
  const choose = (id: string) => {
    const kept = saved.find((one) => one.id === id);
    const asks = kept?.layout.report
      ? asking(kept.query, kept.layout.report)
      : PRESETS.find((one) => one.id === id)?.asks;
    if (asks)
      onChange({
        ...block,
        ...asks,
        title: kept?.name ?? t(PRESETS.find((one) => one.id === id)!.name),
      });
  };
  return (
    <>
      <Labeled label={t("Qué tabla")}>
        <Select value={chosen} onChange={choose} className="text-sm">
          {chosen ? null : (
            <option value="">
              {list ? t("Lista de paquetes a tu manera") : t("Cifras a tu manera")}
            </option>
          )}
          {saved.length ? (
            <optgroup label={t("Plantillas de Informes")}>
              {saved.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </optgroup>
          ) : null}
          <optgroup label={t("Para empezar")}>
            {PRESETS.map((one) => (
              <option key={one.id} value={one.id}>
                {t(one.name)}
              </option>
            ))}
          </optgroup>
        </Select>
      </Labeled>
      {list ? (
        <>
          <Labeled label={t("Agrupar por")}>
            <Select
              value={report.rows[0] ?? ""}
              onChange={(row) =>
                onChange({ ...block, report: { ...report, rows: row ? [row] : [] } })
              }
              className="text-sm"
            >
              <option value="">{t("Sin agrupar")}</option>
              {[...parts.own, ...parts.days].map((part) => (
                <option key={part} value={part}>
                  {nameOfPart(part, fields)}
                </option>
              ))}
            </Select>
          </Labeled>
          <div className="grid gap-2">
            <p className="text-sm text-muted [overflow-wrap:anywhere]">
              {report.fields.map((field) => nameOfField(field, fields)).join(", ")}
            </p>
            <button type="button" onClick={() => setDialog("fields")} className={PLAIN}>
              {t("Elegir propiedades")}
            </button>
          </div>
        </>
      ) : null}
      <Labeled label={t("Qué paquetes")}>
        <Select
          value={closedIn(query)}
          onChange={(value) => onChange({ ...block, query: withClosed(query, value as Closed) })}
          className="text-sm"
        >
          {(Object.keys(CLOSED) as Closed[]).map((key) => (
            <option key={key} value={key}>
              {t(CLOSED[key])}
            </option>
          ))}
        </Select>
      </Labeled>
      {chips.length ? (
        <p className="text-sm text-muted [overflow-wrap:anywhere]">
          {chips.map((one) => sayCondition(one, options)).join(" · ")}
        </p>
      ) : null}
      <button type="button" onClick={() => setDialog("filters")} className={PLAIN}>
        <Filter aria-hidden="true" className="size-4" />
        {t("Filtros")}
      </button>
      {dialog === "filters" ? (
        <FilterDialog
          where={chips}
          options={options}
          one
          onClose={() => setDialog(null)}
          onDone={(where) => {
            const rest = query.where.filter((one) => !chips.includes(one));
            onChange({ ...block, query: { ...query, where: [...rest, ...where] } });
            setDialog(null);
          }}
        />
      ) : dialog === "fields" ? (
        <ColumnsDialog
          title={t("Propiedades")}
          chosen={report.fields}
          all={columnFields(options, true)}
          fields={fields}
          onClose={() => setDialog(null)}
          onDone={(chosen) => {
            onChange({ ...block, report: { ...report, fields: chosen.slice(0, 20) } });
            setDialog(null);
          }}
        />
      ) : null}
    </>
  );
}
