import { useEffect, useState } from "react";
import { intl, t } from "@/app/i18n";
import { formatBytes } from "@/domain/space";
import { nodeHistory } from "@/server/federation.functions";

type Rows = Extract<Awaited<ReturnType<typeof nodeHistory>>, { ok: true }>["rows"];

const DATE: Record<"hour" | "day", Intl.DateTimeFormatOptions> = {
  hour: { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
  // The days are cut at midnight UTC.
  day: { day: "numeric", month: "short", timeZone: "UTC" },
};
const pair = (usual: number | null, most: number | null) =>
  usual === null || most === null ? "—" : `${Math.round(usual)} / ${Math.round(most)} %`;
const size = (value: number | null) => (value === null ? "—" : formatBytes(value));

/** The summaries the Hub keeps of a node. */
export function History({ id }: { id: string }) {
  const [period, setPeriod] = useState<"hour" | "day">("hour");
  const [rows, setRows] = useState<Rows | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let gone = false;
    nodeHistory({ data: { id, period } })
      .then((answer) => {
        if (gone) return;
        setFailed(!answer.ok);
        if (answer.ok) setRows(answer.rows);
      })
      .catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
    };
  }, [id, period]);
  return (
    <div data-ui="federation-history" className="space-y-2">
      <label className="flex items-center gap-3 text-sm text-muted">
        {t("Historial")}
        <select
          value={period}
          onChange={(event) => setPeriod(event.target.value as "hour" | "day")}
          className="h-11 rounded-md border border-line bg-inset px-3 text-sm text-fg"
        >
          <option value="hour">{t("Último día, por horas")}</option>
          <option value="day">{t("Último mes, por días")}</option>
        </select>
      </label>
      {failed ? (
        <p className="text-sm text-danger">{t("No se pudo leer la federación.")}</p>
      ) : rows?.length === 0 ? (
        <p className="text-sm text-muted">{t(UNTOLD)}</p>
      ) : rows ? (
        <div className="max-h-80 overflow-auto">
          <table className="w-full min-w-lg text-left text-sm tabular-nums">
            <thead className="sticky top-0 bg-surface text-xs text-faint">
              <tr>
                <th className="py-2 pr-4 font-normal">{t("Desde")}</th>
                <th className="py-2 pr-4 font-normal">{t("CPU, media y máxima")}</th>
                <th className="py-2 pr-4 font-normal">{t("Memoria, media y máxima")}</th>
                <th className="py-2 pr-4 font-normal">{t("Archivos")}</th>
                <th className="py-2 font-normal">{t("Base de datos")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => (
                <tr key={row.at}>
                  <td className="py-1.5 pr-4 text-muted">
                    {new Date(row.at).toLocaleString(intl(), DATE[period])}
                  </td>
                  <td className="py-1.5 pr-4">{pair(row.cpu, row.cpuMax)}</td>
                  <td className="py-1.5 pr-4">{pair(row.memory, row.memoryMax)}</td>
                  <td className="py-1.5 pr-4">{size(row.files)}</td>
                  <td className="py-1.5">{size(row.database)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

const UNTOLD = "Todavía no hay informes.";
