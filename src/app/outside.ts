import { useCallback, useEffect, useState } from "react";
import { useNotices } from "@/app/notices";
import { sharedFromOutside } from "@/server/visits.functions";

type Places = Awaited<ReturnType<typeof sharedFromOutside>>;

/** What is shared with this person at other instances; null until it is read. */
export function useOutside(): { places: Places | null; reload: () => Promise<void> } {
  const [places, setPlaces] = useState<Places | null>(null);
  const reload = useCallback(
    () =>
      sharedFromOutside()
        .then(setPlaces)
        .catch(() => setPlaces((known) => known ?? [])),
    [],
  );
  // Something shared arrives with its notice.
  const unread = useNotices((state) => state.unread);
  useEffect(() => {
    void reload();
    const look = () => document.visibilityState === "visible" && void reload();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [reload, unread]);
  return { places, reload };
}
