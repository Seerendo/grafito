import { useEffect, useRef, useState } from "react";
import { isOfficeFile } from "@/app/office";
import { isDrawingName } from "@/domain/vault/drawing";
import { isLatexName } from "@/domain/vault/latex";
import { isTableName } from "@/domain/vault/table";
import { docViewers } from "@/server/history.functions";
import type { DocViewer } from "@/server/presence";

/** How often to say it and to ask: with nobody it is shared with, shared, and in company. */
const ALONE_MS = 30_000;
const SHARED_MS = 8_000;
const TOGETHER_MS = 4_000;

export type Viewers = { me: { id: string; name: string } | null; people: DocViewer[] };
const NOBODY: Viewers = { me: null, people: [] };

/** Files that whoever may change them opens ready to edit; the rest are only viewed. */
export const editsInPlace = (name = ""): boolean =>
  isTableName(name) || isDrawingName(name) || isLatexName(name) || isOfficeFile(name);

/**
 * Who else has a document of any kind in front of them, and that this person does, viewing or
 * editing it. Only while the tab is visible; it is withdrawn on closing.
 */
export function useViewers({
  docId,
  shareId,
  editing,
  shared,
}: {
  docId: string | null;
  shareId?: string;
  editing: boolean;
  /** Others may open it: worth asking more often. */
  shared: boolean;
}): Viewers {
  const [viewers, setViewers] = useState(NOBODY);
  /** The last time it was said, so that leaving is never overtaken by it. */
  const said = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => setViewers(NOBODY), [docId, shareId]);
  useEffect(() => {
    if (!docId) return;
    const where = { docId, editing, ...(shareId ? { shareId } : {}) };
    let closed = false;
    let timer = 0;
    let turn = 0;
    const beat = async () => {
      window.clearTimeout(timer);
      const mine = ++turn;
      let others = 0;
      if (document.visibilityState === "visible") {
        const asked = docViewers({ data: { ...where, here: true } }).catch(() => null);
        said.current = asked;
        const answer = await asked;
        if (closed || mine !== turn) return;
        const next = answer?.ok ? { me: answer.me, people: answer.people } : NOBODY;
        others = next.people.length;
        setViewers((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
      }
      timer = window.setTimeout(
        () => void beat(),
        others ? TOGETHER_MS : shared ? SHARED_MS : ALONE_MS,
      );
    };
    const look = () => {
      if (document.visibilityState === "visible") void beat();
    };
    void beat();
    document.addEventListener("visibilitychange", look);
    return () => {
      closed = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [docId, shareId, editing, shared]);
  // Apart from the above: going from viewing to editing is not leaving.
  useEffect(() => {
    if (!docId) return;
    const where = { docId, editing: false, ...(shareId ? { shareId } : {}) };
    // Also when the tab closes or reloads, where an ordinary request would be cancelled.
    const leave = () =>
      void docViewers({
        data: { ...where, here: false },
        fetch: (input, init) => fetch(input, { ...init, keepalive: true }),
      }).catch(() => undefined);
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      void said.current.then(leave);
    };
  }, [docId, shareId]);
  return viewers;
}
