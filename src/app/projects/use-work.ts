import { useCallback, useEffect, useRef, useState } from "react";
import { localDay, useWorkNews, failed } from "@/app/projects/work";
import type { View } from "@/app/projects/views";
import { ownOf } from "@/app/projects/views";
import type { FoundPackage, GroupCount } from "@/server/projects/query";
import { workCounts, workFind, workGroups } from "@/server/work-views.functions";

/** What a table and a timeline show: page after page, read again when something in it changes. */

type Found = {
  packages: FoundPackage[];
  names: Record<string, string>;
  next: string | null;
  groups: GroupCount[];
};
const STEP = 50;
/** As many as one question answers. */
const MOST = 200;
/** How many of each question were on the screen: coming back finds as many. */
const were = new Map<string, number>();

export function useWork(view: View, projectId: string | null) {
  const { query, layout } = view;
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** Only the answer to the last question counts. */
  const turn = useRef(0);
  const count = useRef(0);
  count.current = found?.packages.length ?? 0;
  const key = JSON.stringify([
    query,
    layout.group,
    ownOf([...layout.columns, layout.group]),
    layout.tree && !layout.group,
  ]);
  const latest = useRef({ query, layout, key });
  latest.current = { query, layout, key };
  if (found) were.set(key, found.packages.length);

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
      const { query, layout, key } = latest.current;
      // Of a tree, as many as can be: one is seen under what it is in only if both came.
      const step = layout.tree && !layout.group ? MOST : STEP;
      const first = Math.min(MOST, Math.max(step, were.get(key) ?? 0));
      const [page, groups] = await Promise.all([
        // As many as there were, so that the list does not get shorter under the pointer.
        read(null, again ? Math.min(MOST, Math.max(step, count.current)) : first),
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

type All = {
  packages: FoundPackage[];
  names: Record<string, string>;
  /** How many the question finds, also those that did not come. */
  total: number;
};

/**
 * What a timeline draws: page after page up to `most`, never more by mistake, and how many
 * there are in all. While it reads again, what there was stays.
 */
export function useAllWork(view: View, projectId: string | null, most: number) {
  const { query, layout } = view;
  const [found, setFound] = useState<All | null>(null);
  const [error, setError] = useState("");
  /** How many came so far, while the first reading lasts. */
  const [read, setRead] = useState(0);
  const turn = useRef(0);
  const key = JSON.stringify([query, layout.group, most]);
  const latest = useRef({ query, layout, most });
  latest.current = { query, layout, most };

  const load = useCallback(async () => {
    const mine = (turn.current += 1);
    const { query, layout, most } = latest.current;
    const today = localDay();
    const counted = workCounts({ data: { queries: [query], today } }).catch(() => null);
    const packages: FoundPackage[] = [];
    const here = new Set<string>();
    const names: Record<string, string> = {};
    let after: string | null = null;
    setRead(0);
    do {
      const page: Awaited<ReturnType<typeof workFind>> | null = await workFind({
        data: {
          query,
          today,
          group: layout.group,
          fields: ownOf([layout.group]),
          limit: MOST,
          after,
        },
      }).catch(() => null);
      if (mine !== turn.current) return;
      if (!page?.ok) return setError(failed(page).error);
      // One that moved meanwhile may come twice.
      for (const item of page.packages)
        if (!here.has(item.id)) {
          here.add(item.id);
          packages.push(item);
        }
      Object.assign(names, page.names);
      after = page.next;
      setRead(packages.length);
    } while (after && packages.length < most);
    const total = await counted;
    if (mine !== turn.current) return;
    setFound({
      packages: packages.slice(0, most),
      names,
      total: total?.ok ? Math.max(total.counts[0]!, packages.length) : packages.length,
    });
    setError("");
  }, []);
  useEffect(() => void load(), [load, key]);
  useWorkNews(
    (event) => projectId === null || event.projectId === projectId || query.inside,
    () => void load(),
  );
  return { found, error, read };
}
