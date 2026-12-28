import { useState, type DragEvent } from "react";
import { t } from "@/app/i18n";
import { failed, localDay } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { moveTo, stepOf, type Move, type Spot } from "@/domain/projects/tree-move";
import type { FoundPackage } from "@/server/projects/query";
import { workDrop } from "@/server/work-views.functions";

/**
 * Rows of a tree that are taken with the pointer or from a menu: inside another one, or before and
 * after it. `sorted`: something else gives them their order, and only where they are inside changes.
 */
export function useTreeDrag(rows: readonly FoundPackage[], sorted: boolean, onDone: () => void) {
  const [dragging, setDragging] = useState<FoundPackage | null>(null);
  const [over, setOver] = useState<{ id: string; spot: Spot } | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async (item: FoundPackage, move: Move | null) => {
    if (!move || busy) return;
    const moves = move.parentId !== item.parentId;
    const near = sorted
      ? { after: null, before: null }
      : { after: move.after, before: move.before };
    if (!moves && !near.after && !near.before) return;
    setBusy(true);
    const answer = await workDrop({
      data: {
        id: item.id,
        version: item.version,
        projectId: item.projectId,
        today: localDay(),
        ...(moves ? { patch: { parentId: move.parentId } } : {}),
        ...near,
      },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) {
      const { error, fields } = failed(answer);
      toast(t(fields[0]?.message ?? error, fields[0]?.vars), "danger");
    }
    onDone();
  };
  const spotOf = (event: DragEvent<HTMLElement>): Spot => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = (event.clientY - box.top) / box.height;
    // In another order there is no before and after.
    return sorted ? "inside" : at < 0.28 ? "before" : at > 0.72 ? "after" : "inside";
  };
  const end = () => {
    setDragging(null);
    setOver(null);
  };
  return {
    dragging,
    over,
    busy,
    step: (item: FoundPackage, way: "up" | "down" | "in" | "out") => {
      const move = stepOf(rows, item.id, way);
      if (!move || (sorted && (way === "up" || way === "down"))) return null;
      return () => void go(item, move);
    },
    grip: (item: FoundPackage) => ({
      draggable: true,
      onDragStart: (event: DragEvent<HTMLElement>) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", item.ref);
        const row = event.currentTarget.closest("tr");
        if (row) event.dataTransfer.setDragImage(row, 16, 16);
        setDragging(item);
      },
      onDragEnd: end,
    }),
    row: (item: FoundPackage) => ({
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!dragging) return;
        const spot = spotOf(event);
        const may =
          item.projectId === dragging.projectId && moveTo(rows, dragging.id, item.id, spot);
        if (!may) return setOver(null);
        event.preventDefault();
        if (over?.id !== item.id || over.spot !== spot) setOver({ id: item.id, spot });
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        if (!dragging) return;
        event.preventDefault();
        void go(dragging, moveTo(rows, dragging.id, item.id, spotOf(event)));
        end();
      },
    }),
  };
}
