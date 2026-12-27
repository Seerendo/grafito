import { useCallback, useEffect, useRef, useState } from "react";
import { localDay, useWorkNews, failed } from "@/app/projects/work";
import type { View } from "@/app/projects/views";
import { ownOf } from "@/app/projects/views";
import type { FoundPackage, GroupCount } from "@/server/projects/query";
import { workFind, workGroups } from "@/server/work-views.functions";

/** What a table shows: page after page, read again when something in it changes. */

type Found = {
  packages: FoundPackage[];
  names: Record<string, string>;
  next: string | null;
  groups: GroupCount[];
};
const STEP = 50;
/** As many as one question answers. */
const MOST = 200;

export function useWork(view: View, projectId: string | null) {
  const { query, layout } = view;
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** Only the answer to the last question counts. */
  const turn = useRef(0);
  const count = useRef(0);
  count.current = found?.packages.length ?? 0;
  const key = JSON.stringify([query, layout.group, ownOf([...layout.columns, layout.group])]);
  const latest = useRef({ query, layout });
  latest.current = { query, layout };

  const read = useCallback(async (after: string | null, limit: number) => {
    const { query, layout } = latest.current;
    return workFind({
      data: {
        query,
        today: localDay(),
        group: layout.group,
        fields: ownOf([...layout.columns, layout.group]),
        limit,
        after,
      },
    }).catch(() => null);
  }, []);
  const load = useCallback(
    async (again = true) => {
      const mine = (turn.current += 1);
      const { query, layout } = latest.current;
      const [page, groups] = await Promise.all([
        // As many as there were, so that the list does not get shorter under the pointer.
        read(null, again ? Math.min(MOST, Math.max(STEP, count.current)) : STEP),
        layout.group
          ? workGroups({ data: { query, today: localDay(), group: layout.group } }).catch(
              () => null,
            )
          : null,
      ]);
      if (mine !== turn.current) return;
      if (page?.ok)
        setFound({
          packages: page.packages,
          names: page.names,
          next: page.next,
          groups: groups?.ok ? groups.groups : [],
        });
      else setFound(null);
      setError(page?.ok ? "" : failed(page).error);
    },
    [read],
  );
  useEffect(() => void load(false), [load, key]);
  const more = async () => {
    if (!found?.next || busy) return;
    const mine = turn.current;
    setBusy(true);
    const page = await read(found.next, STEP);
    setBusy(false);
    if (mine !== turn.current) return;
    if (!page?.ok) return setError(failed(page).error);
    setFound((before) => {
      if (!before) return before;
      // One that moved meanwhile may come twice.
      const here = new Set(before.packages.map((item) => item.id));
      return {
        ...before,
        packages: [...before.packages, ...page.packages.filter((item) => !here.has(item.id))],
        names: { ...before.names, ...page.names },
        next: page.next,
      };
    });
  };
  useWorkNews(
    (event) => projectId === null || event.projectId === projectId || query.inside,
    () => void load(),
  );
  return { found, error, busy, load, more };
}
