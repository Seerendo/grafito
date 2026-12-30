import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { NotRead } from "@/components/ui/NotRead";
import { MOVE_NAMES, type StockMove } from "@/domain/stock";
import { stockMoves } from "@/server/stock.functions";
import { LIST, moment, PLAIN } from "@/components/modules/text";
import { amount } from "./text";

/** The movements of an organization, or of one item, the last one first. */
export function Moves({
  orgId,
  itemId,
  placeId,
  seen,
}: {
  orgId: string;
  itemId?: string;
  placeId?: string;
  /** Read again when it changes. */
  seen: number;
}) {
  const [moves, setMoves] = useState<StockMove[] | null>(null);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const turn = useRef(0);
  const load = useCallback(
    async (before?: number) => {
      const mine = ++turn.current;
      const answer = await stockMoves({ data: { orgId, itemId, placeId, before } }).catch(
        () => null,
      );
      if (mine !== turn.current) return;
      setFailed(!answer?.ok);
      if (!answer?.ok) return;
      setMoves((had) => (before && had ? [...had, ...answer.moves] : answer.moves));
      setMore(answer.more);
    },
    [orgId, itemId, placeId],
  );
  useEffect(() => void load(), [load, seen]);
  if (failed) return <NotRead onRetry={() => void load()} />;
  if (!moves) return <p className="text-sm text-muted">{t("Cargando…")}</p>;
  if (!moves.length)
    return <p className="text-sm text-muted">{t("Todavía no hay movimientos.")}</p>;
  return (
    <div className="space-y-3">
      <ul data-ui="stock-moves" className={LIST}>
        {moves.map((move) => (
          <li
            key={move.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm"
          >
            <span className="w-24 shrink-0 text-muted">{t(MOVE_NAMES[move.kind])}</span>
            <span className="min-w-40 flex-1">
              {itemId ? null : (
                <span className="block font-medium [overflow-wrap:anywhere]">{move.item}</span>
              )}
              <span className="block text-xs text-muted">
                {[move.from, move.to].filter(Boolean).join(" → ")}
                {move.reason ? ` · ${move.reason}` : ""}
              </span>
              <span className="block text-xs text-faint">
                {move.actor} · {moment(move.at)}
              </span>
            </span>
            <span className="shrink-0 tabular-nums">
              {move.kind === "transfer" ? "" : move.from ? "−" : "+"}
              {amount(move.quantity, move.unit)}
            </span>
          </li>
        ))}
      </ul>
      {more ? (
        <button type="button" onClick={() => void load(moves.at(-1)!.seq)} className={PLAIN}>
          {t("Ver más")}
        </button>
      ) : null}
    </div>
  );
}
