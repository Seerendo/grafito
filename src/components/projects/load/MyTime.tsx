import { ArrowLeft, ArrowRight, Download, FileSpreadsheet } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, showDay } from "@/app/projects/look";
import { saveFile, type FileFormat } from "@/app/projects/views";
import { failed, localDay, showMinutes } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { addDays, dayNumber, weekday } from "@/domain/calendar/time";
import type { XlsxCell } from "@/domain/projects/xlsx";
import type { MyEntry } from "@/server/projects/time";
import { myTime } from "@/server/time.functions";
import { workLeave } from "@/server/work-views.functions";
import { WorkCalendarEditor } from "../setup/Calendar";
import { LoadBoard } from "./LoadBoard";

/** One's own time: what is ahead, the hours logged and the days one works. */
export function MyTime({ me, onOpen }: { me: string; onOpen: (ref: string) => void }) {
  return (
    <div data-ui="my-time" className="grid grid-cols-1 gap-8">
      <p className="max-w-[90ch] text-sm text-muted">
        {t(
          "Esto es tuyo. Quien dirige un proyecto ve tu carga y tus horas en ese proyecto, cuánto tienes libre y qué días no estás; y quien lleva la carga de tu organización, la de todos tus proyectos, sin los nombres de los que no alcanza.",
        )}
      </p>
      <section className="grid min-w-0 gap-3">
        <h2 className="text-base font-semibold">{t("Lo que tienes por delante")}</h2>
        <LoadBoard scope={{ kind: "me" }} onOpen={onOpen} />
      </section>
      <div className="grid items-start gap-8 @5xl:grid-cols-2">
        <MyHours onOpen={onOpen} />
        <section className="grid min-w-0 gap-3">
          <h2 className="text-base font-semibold">{t("Tus horas de trabajo y tus ausencias")}</h2>
          <WorkCalendarEditor scope="person" ownerId={me} />
        </section>
      </div>
    </div>
  );
}

type Hours = { entries: MyEntry[]; other: { day: string; minutes: number }[] };

/** The hours logged in a week, by day. */
function MyHours({ onOpen }: { onOpen: (ref: string) => void }) {
  const today = localDay();
  const [from, setFrom] = useState(() => addDays(today, -weekday(dayNumber(today))));
  const [read, setRead] = useState<Hours | null>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const to = addDays(from, 6);
  useEffect(() => {
    let live = true;
    void myTime({ data: { from, to: addDays(from, 6) } })
      .catch(() => null)
      .then((answer) => {
        if (!live) return;
        if (answer?.ok) setRead(answer);
        setError(answer?.ok ? "" : failed(answer).error);
      });
    return () => {
      live = false;
    };
  }, [from]);
  const days = Array.from({ length: 7 }, (_, index) => addDays(from, index)).filter(
    (day) =>
      read?.entries.some((one) => one.day === day) || read?.other.some((one) => one.day === day),
  );
  const count = (list: { minutes: number }[]) => list.reduce((all, one) => all + one.minutes, 0);
  const counted = (read?.entries ?? []).filter((one) => one.state !== "rejected");
  /** The week to a file, without the packages whose classification does not let them out. */
  const download = async (hours: Hours, format: FileFormat) => {
    setSending(true);
    const ids = [...new Set(hours.entries.map((one) => one.packageId))];
    const answer = await workLeave({ data: { ids } }).catch(() => null);
    setSending(false);
    if (!answer?.ok) return toast(t(failed(answer).error), "danger");
    const may = new Set(answer.ids);
    const going = hours.entries.filter((one) => may.has(one.packageId));
    const lines: { day: string; cells: XlsxCell[] }[] = [
      ...going.map((one) => ({
        day: one.day,
        cells: [
          one.minutes,
          one.ref,
          one.title,
          one.projectName,
          one.note,
          one.state === "open" ? "" : one.state === "approved" ? t("Aprobada") : t("Rechazada"),
        ],
      })),
      ...hours.other.map((one) => ({ day: one.day, cells: [one.minutes, "", t("Otro trabajo")] })),
    ].sort((a, b) => a.day.localeCompare(b.day));
    const rows = lines.map(({ day, cells }) => [{ day }, ...cells]);
    const head = [
      t("Día"),
      t("Minutos"),
      t("Referencia"),
      t("Paquete"),
      t("Proyecto"),
      t("Nota"),
      t("Estado"),
    ];
    saveFile([head, ...rows], t("Horas del {0} al {1}", { 0: from, 1: to }), format);
    const left = hours.entries.length - going.length;
    toast(
      left
        ? t("{total} en el archivo. {left} no salen por su clasificación.", {
            total: rows.length,
            left,
          })
        : t("{total} en el archivo.", { total: rows.length }),
    );
  };
  return (
    <section data-ui="my-hours" className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-base font-semibold">{t("Tus horas apuntadas")}</h2>
        <button
          type="button"
          onClick={() => setFrom(addDays(from, -7))}
          aria-label={t("Semana anterior")}
          className={PLAIN}
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
        </button>
        <span className="text-sm tabular-nums">
          {t("Del {0} al {1}", { 0: showDay(from), 1: showDay(to) })}
        </span>
        <button
          type="button"
          disabled={addDays(from, 7) > today}
          onClick={() => setFrom(addDays(from, 7))}
          aria-label={t("Semana siguiente")}
          className={PLAIN}
        >
          <ArrowRight aria-hidden="true" className="size-4" />
        </button>
        {read && days.length ? (
          <>
            <button
              type="button"
              disabled={sending}
              onClick={() => void download(read, "csv")}
              aria-label={t("Descargar CSV")}
              title={t("Descargar CSV")}
              className={PLAIN}
            >
              <Download aria-hidden="true" className="size-4" />
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={() => void download(read, "xlsx")}
              aria-label={t("Descargar XLSX")}
              title={t("Descargar XLSX")}
              className={PLAIN}
            >
              <FileSpreadsheet aria-hidden="true" className="size-4" />
            </button>
          </>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : !read ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : !days.length ? (
        <p className="text-sm text-muted">
          {t("Esa semana no has apuntado horas. Se apuntan en cada paquete.")}
        </p>
      ) : (
        <>
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface text-sm">
            {days.map((day) => (
              <li key={day} className="grid gap-1 px-3 py-2">
                <span className="font-medium">{showDay(day)}</span>
                {read.entries
                  .filter((one) => one.day === day)
                  .map((one) => (
                    <button
                      key={one.id}
                      type="button"
                      onClick={() => onOpen(one.ref)}
                      className="flex flex-wrap gap-x-3 text-left hover:underline"
                    >
                      <span className="w-16 tabular-nums">{showMinutes(one.minutes)}</span>
                      <span className="min-w-40 flex-1 [overflow-wrap:anywhere]">
                        <span className="mr-2 font-mono text-xs text-muted">{one.ref}</span>
                        {one.title}
                      </span>
                      {one.state === "open" ? null : (
                        <span className="text-xs text-muted">
                          {one.state === "approved" ? t("Aprobada") : t("Rechazada")}
                        </span>
                      )}
                    </button>
                  ))}
                {read.other
                  .filter((one) => one.day === day)
                  .map((one) => (
                    <span key={one.day} className="text-muted">
                      {t("{0} de otro trabajo", { 0: showMinutes(one.minutes) })}
                    </span>
                  ))}
              </li>
            ))}
          </ul>
          <p className="text-sm">
            {t("En la semana: {0}", { 0: showMinutes(count(counted) + count(read.other)) })}
          </p>
        </>
      )}
    </section>
  );
}
