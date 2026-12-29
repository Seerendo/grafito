import { createElement, useRef, type RefObject } from "react";
import { t } from "@/app/i18n";
import { useWorkCodes } from "@/app/projects/codes";
import { INK } from "@/app/projects/look";
import { iconOf } from "@/app/projects/work";
import { workOffer } from "@/server/links.functions";
import type { ListedPackage } from "@/server/projects/packages";
import { useWritten } from "./use-written";

/** What is being written after a #: a number, a reference or words of a title. */
const WRITING = /(?:^|[^\p{L}\p{N}#&/])#((?:[\p{L}\p{N}._'-]+ ?){0,5})$/u;
/** Letters that come together ask once. */
const WAIT_MS = 150;

/** The list of packages that opens over the field when a # is written. */
export function useTasks(
  conversationId: string,
  field: RefObject<HTMLTextAreaElement | null>,
  onPick: (at: number, ref: string) => void,
) {
  const off = !useWorkCodes().size;
  const turn = useRef(0);
  const tasks = useWritten<ListedPackage>({
    field,
    writing: WRITING,
    off,
    find: async (query) => {
      const mine = ++turn.current;
      if (query) await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
      if (turn.current !== mine) return [];
      const answer = await workOffer({ data: { query, conversationId } }).catch(() => null);
      return answer?.ok ? answer.packages : [];
    },
    onPick: (at, item) => onPick(at, item.ref),
    keyOf: (item) => item.id,
    label: t("Nombrar una tarea"),
    ui: "chat-tasks",
    row: (item) => (
      <>
        {createElement(iconOf(item.type.icon), {
          "aria-hidden": true,
          className: `size-4 shrink-0 ${INK[item.type.color] ?? INK.slate}`,
        })}
        <span className="shrink-0 font-mono text-xs text-muted">{item.ref}</span>
        <span
          title={item.title}
          className={`min-w-0 flex-1 truncate ${item.closed ? "text-muted line-through" : "text-fg"}`}
        >
          {item.title}
        </span>
        <span className="max-w-28 shrink-0 truncate text-xs text-faint">{t(item.status.name)}</span>
      </>
    ),
  });
  return { ...tasks, off };
}
