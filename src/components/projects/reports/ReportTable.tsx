import { t } from "@/app/i18n";
import type { Grid } from "@/app/projects/report";
import type { Condition } from "@/domain/projects/query";

const LINK = "underline decoration-line underline-offset-4 hover:decoration-current";
const LOOK = { data: "", group: "bg-elevated/60 font-medium", total: "bg-elevated font-semibold" };

/** A report as a table: its groups with what they add up to, and the total. */
export function ReportTable({
  grid,
  stale,
  onAsk,
  onOpen,
}: {
  grid: Grid;
  /** Another one is being made. */
  stale: boolean;
  /** With what it crosses, in words. */
  onAsk: (ask: Condition[], count: string, said: string[]) => void;
  onOpen: (ref: string) => void;
}) {
  const last = grid.head.length - 1;
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={grid.title}
      aria-busy={stale}
      className={`relative max-h-[75vh] overflow-auto @4xl:max-h-none @4xl:min-h-0 rounded-xl border border-line bg-surface ${stale ? "opacity-60" : ""}`}
    >
      <table data-ui="report-table" className="w-full border-collapse text-sm">
        <thead className="sticky top-0 z-10 bg-elevated text-left">
          {grid.head.map((row, line) => (
            <tr key={line}>
              {row.map((text, at) => (
                <th
                  key={at}
                  scope="col"
                  className={`px-3 py-2 font-medium whitespace-nowrap ${
                    line === last ? "border-b border-line" : ""
                  } ${grid.numbers[at] ? "text-right" : ""}`}
                >
                  {text}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {grid.rows.map((row, line) => (
            <tr key={line} data-row={row.kind} className={`border-t border-line ${LOOK[row.kind]}`}>
              {row.cells.map(({ text, ask, said = [], open }, at) => (
                <td
                  key={at}
                  style={
                    at === 0 && grid.labels === 1 && row.depth
                      ? { paddingInlineStart: `${0.75 + row.depth}rem` }
                      : undefined
                  }
                  className={`px-3 py-1.5 align-top ${
                    grid.numbers[at] ? "text-right whitespace-nowrap tabular-nums" : "min-w-24"
                  }`}
                >
                  {ask ? (
                    <button
                      type="button"
                      onClick={() => onAsk(ask, text, said)}
                      title={t("Ver esos paquetes")}
                      className={`-my-1.5 min-h-9 min-w-9 text-right ${LINK}`}
                    >
                      {text}
                    </button>
                  ) : open ? (
                    <button
                      type="button"
                      onClick={() => onOpen(open)}
                      className={`text-left ${LINK}`}
                    >
                      {text}
                    </button>
                  ) : (
                    text
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
