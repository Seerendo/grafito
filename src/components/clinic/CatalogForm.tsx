import { Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { intl, t } from "@/app/i18n";
import { INPUT, ROW, TextInput } from "@/components/modules/fields";
import { FormPage } from "@/components/modules/FormPage";
import { PaneBody, PaneStrip, type Pane } from "@/components/modules/Panes";
import { Part } from "@/components/modules/parts";
import { Pick } from "@/components/modules/Pick";
import { toFirstWrong, useSending } from "@/components/modules/sending";
import { useUnsaved } from "@/components/modules/tabs";
import { PRIMARY } from "@/components/modules/text";
import {
  CATALOG_NAMES,
  CATALOG_WITHIN,
  usualHours,
  validHours,
  type CatalogItem,
  type CatalogKind,
  type Hours,
} from "@/domain/clinic-agenda";
import { standardOf, standardsOf } from "@/domain/clinic-standards";
import { FIRST_STEP_NAMES, FIRST_STEPS, type FirstStep } from "@/domain/clinic-nursing";
import { saveClinicCatalog } from "@/server/clinic-catalog.functions";
import { ZONE, type Catalog } from "./use-catalog";

/** One of a catalogue, new or to be changed, in the place of its list. */
export function CatalogForm({
  orgId,
  kind,
  item,
  catalog,
  onBack,
  onSaved,
  onTell,
}: {
  orgId: string;
  kind: CatalogKind;
  item?: CatalogItem;
  catalog: Catalog;
  onBack: () => void;
  onSaved: (item: CatalogItem) => void;
  onTell: (change: { dirty: boolean }) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [had] = useState(() => ({
    name: item?.name ?? "",
    code: item?.code ?? "",
    parentId: item?.details.parentId ?? "",
    specialtyId: item?.details.specialtyId ?? "",
    firstStep: item?.details.firstStep ?? ("nursing" as FirstStep),
    serviceIds: item?.details.serviceIds ?? [],
    hours: item?.details.hours ?? (kind === "professional" ? usualHours() : []),
    minutes: String(item?.details.minutes ?? 30),
  }));
  const [data, setData] = useState(had);
  const [tried, setTried] = useState(false);
  const [pane, setPane] = useState("data");
  const { busy, error, send } = useSending();
  const dirty = JSON.stringify(data) !== JSON.stringify(had);
  useUnsaved(dirty, onTell);
  const set = (change: Partial<typeof had>) => setData((now) => ({ ...now, ...change }));
  const minutes = Number(data.minutes);
  const within = CATALOG_WITHIN[kind];
  const standards = standardsOf(kind);
  const found = {
    name: data.name.trim() ? "" : t("Escribe el nombre."),
    minutes:
      kind !== "visit" || (Number.isInteger(minutes) && minutes >= 5 && minutes <= 720)
        ? ""
        : t("Entre 5 y 720 minutos."),
    parentId: within && !data.parentId ? t("Elige de cuál es.") : "",
    hours: validHours(data.hours) ? "" : t("Revisa el horario: se pisa o no acaba."),
  };
  const wrong = tried ? found : { name: "", minutes: "", hours: "", parentId: "" };
  const services = catalog.items?.filter(
    (one) => one.kind === "service" && (one.active || had.serviceIds.includes(one.id)),
  );
  const zone = item?.details.zone ?? ZONE;
  const panes: Pane[] = [
    {
      id: "data",
      name: t("Datos"),
      wrong: Boolean(wrong.name),
      show: () => (
        <Part title={t("Datos")}>
          <div className={ROW}>
            <TextInput
              label={t("Nombre")}
              required
              autoFocus={!item}
              most={120}
              value={data.name}
              onChange={(name) => set({ name })}
              error={wrong.name}
            />
            <TextInput
              label={t("Código")}
              most={20}
              value={data.code}
              onChange={(code) => set({ code })}
              hint={item || data.code ? undefined : t("En blanco, sale del nombre.")}
            />
            {standards.length ? (
              <Pick
                label={t("Código de HL7")}
                choices={standards.map(({ code, name, label }) => ({
                  id: code,
                  name: `${code} · ${name}`,
                  hint: label,
                }))}
                value={standardOf(kind, data.code)?.code ?? ""}
                onChange={(code) => set({ code })}
                none={t("Código propio")}
              />
            ) : null}
            {kind === "service" || kind === "professional" ? (
              <Pick
                label={t("Especialidad")}
                choices={catalog.choices("specialty", had.specialtyId)}
                value={data.specialtyId}
                onChange={(specialtyId) => set({ specialtyId })}
                none={t("Sin indicar")}
                onMake={catalog.make("specialty")}
              />
            ) : null}
            {kind === "service" ? (
              <Pick
                label={t("Al llegar pasa a")}
                required
                choices={FIRST_STEPS.map((id) => ({ id, name: t(FIRST_STEP_NAMES[id]) }))}
                value={data.firstStep}
                onChange={(id) => id && set({ firstStep: id as FirstStep })}
              />
            ) : null}
            {kind === "visit" ? (
              <TextInput
                label={t("Duración en minutos")}
                required
                inputMode="numeric"
                most={3}
                value={data.minutes}
                onChange={(minutes) => set({ minutes })}
                error={wrong.minutes}
              />
            ) : null}
            {within ? (
              <Pick
                label={within === "province" ? t("Provincia") : t("Cantón")}
                required
                choices={catalog.choices(within, had.parentId)}
                value={data.parentId}
                onChange={(parentId) => set({ parentId })}
                onMake={within === "province" ? catalog.make(within) : undefined}
                error={wrong.parentId}
              />
            ) : null}
          </div>
        </Part>
      ),
    },
    ...(kind === "professional" && services?.length
      ? [
          {
            id: "services",
            name: t("Servicios"),
            show: () => (
              <Part title={t("Servicios que atiende")}>
                <div className={ROW}>
                  <label className="flex min-h-11 items-center gap-3 text-sm basis-full!">
                    <input
                      type="checkbox"
                      checked={!data.serviceIds.length}
                      // Any of the others is what takes it away.
                      disabled={!data.serviceIds.length}
                      onChange={() => set({ serviceIds: [] })}
                    />
                    {t("Todos")}
                  </label>
                  {services.map((one) => (
                    <label key={one.id} className="flex min-h-11 items-center gap-3 text-sm">
                      <input
                        type="checkbox"
                        checked={data.serviceIds.includes(one.id)}
                        onChange={(event) =>
                          set({
                            serviceIds: event.target.checked
                              ? [...data.serviceIds, one.id]
                              : data.serviceIds.filter((id) => id !== one.id),
                          })
                        }
                      />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{one.name}</span>
                    </label>
                  ))}
                </div>
              </Part>
            ),
          },
        ]
      : []),
    ...(kind === "professional"
      ? [
          {
            id: "hours",
            name: t("Horario"),
            wrong: Boolean(wrong.hours),
            show: () => (
              <Part title={t("Horario")}>
                <HoursFields hours={data.hours} onChange={(hours) => set({ hours })} />
                {wrong.hours ? (
                  <p role="alert" className="text-sm text-danger">
                    {wrong.hours}
                  </p>
                ) : null}
                {zone === ZONE ? null : <p className="text-xs text-muted">{zone}</p>}
              </Part>
            ),
          },
        ]
      : []),
  ];
  return (
    <FormPage
      name="clinic-catalog-form"
      panes={
        panes.length > 1 ? (
          <PaneStrip
            label={t(CATALOG_NAMES[kind])}
            panes={panes}
            current={pane}
            onChange={setPane}
          />
        ) : undefined
      }
      title={item ? t(item.name) : t("{0}: nuevo", { 0: t(CATALOG_NAMES[kind]) })}
      dirty={dirty}
      onBack={onBack}
      error={error}
      foot={
        <button type="submit" disabled={busy || !dirty} className={PRIMARY}>
          {t("Guardar")}
        </button>
      }
      onSubmit={(event) => {
        if (!dirty) return;
        if (Object.values(found).some(Boolean)) {
          setTried(true);
          setPane(found.hours && !found.name ? "hours" : "data");
          return toFirstWrong(box.current);
        }
        void send(event, async () => {
          const answer = await saveClinicCatalog({
            data: {
              ...(item ? { id: item.id } : {}),
              orgId,
              kind,
              name: data.name,
              code: data.code,
              active: item?.active ?? true,
              details: {
                ...(within ? { parentId: data.parentId } : {}),
                ...(data.specialtyId ? { specialtyId: data.specialtyId } : {}),
                ...(kind === "visit" ? { minutes } : {}),
                ...(kind === "service" ? { firstStep: data.firstStep } : {}),
                ...(kind === "professional"
                  ? { serviceIds: data.serviceIds, hours: data.hours, zone }
                  : {}),
              },
            },
          });
          if (answer.ok) onSaved(answer.item);
          return answer;
        });
      }}
    >
      <div ref={box}>
        <PaneBody panes={panes} current={pane} />
      </div>
    </FormPage>
  );
}

const DAYS = [1, 2, 3, 4, 5, 6, 7];
/** The 4th of January of 2027 is a Monday. */
const dayName = (day: number) =>
  new Date(2027, 0, 3 + day).toLocaleDateString(intl(), { weekday: "long" });
const written = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/** When somebody works, each day with its stretches. */
function HoursFields({
  hours,
  onChange,
}: {
  hours: readonly Hours[];
  onChange: (hours: Hours[]) => void;
}) {
  const time = (at: number, end: "from" | "to", label: string) => (
    <input
      type="time"
      aria-label={label}
      value={written(hours[at]![end] % 1440)}
      onChange={(event) => {
        const [hour, minute] = event.target.value.split(":").map(Number);
        if (hour === undefined || minute === undefined || Number.isNaN(hour)) return;
        const said = hour * 60 + minute;
        onChange(
          hours.map((one, index) =>
            // Until midnight is the end of that day.
            index === at ? { ...one, [end]: end === "to" && !said ? 1440 : said } : one,
          ),
        );
      }}
      className={`${INPUT} max-w-32`}
    />
  );
  return (
    <ul className="divide-y divide-line">
      {DAYS.map((day) => {
        const name = dayName(day);
        const mine = hours.flatMap((one, at) => (one.day === day ? [{ ...one, at }] : []));
        const last = mine.at(-1);
        const next = last ? Math.min(last.to + 60, 1380) : 480;
        return (
          <li key={day} className="flex flex-wrap items-center gap-3 py-2 text-sm">
            <span className="w-24 capitalize">{name}</span>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
              {mine.map(({ at }) => (
                <span key={at} className="flex items-center gap-2">
                  {time(at, "from", t("{0}, desde", { 0: name }))}
                  <span aria-hidden="true">–</span>
                  {time(at, "to", t("{0}, hasta", { 0: name }))}
                  <button
                    type="button"
                    aria-label={t("Quitar {0}", { 0: name })}
                    title={t("Quitar")}
                    onClick={() => onChange(hours.filter((_, index) => index !== at))}
                    className="grid size-11 place-items-center text-muted hover:text-fg"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </button>
                </span>
              ))}
              <button
                type="button"
                aria-label={t("Añadir tramo: {0}", { 0: name })}
                title={t("Añadir tramo")}
                onClick={() =>
                  onChange([...hours, { day, from: next, to: Math.min(next + 240, 1440) }])
                }
                className="grid size-11 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
              >
                <Plus className="size-4" aria-hidden="true" />
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
