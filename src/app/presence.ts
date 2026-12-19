import { useEffect, useRef, useState, type RefObject } from "react";
import { notePresence } from "@/server/history.functions";

/** Somebody else editing the note, and where: their caret or selection in their own text. */
export type Person = { id: string; name: string; start: number; end: number };

/** A newer version of the note than the one this client knows. */
export type Newer = {
  updatedAt: number;
  /** Only for shared notes: one's own come through the vault's synchronization. */
  text: { title: string; content: string; updatedBy: string } | null;
};

/** How often to ask: alone, in a shared note, and with somebody else in it. */
const ALONE_MS = 10_000;
const SHARED_MS = 4_000;
const TOGETHER_MS = 1_200;

/** Notes somebody else is editing right now; synchronization merges them as they arrive. */
const live = new Set<string>();
export const isLive = (docId: string): boolean => live.has(docId);

/**
 * Other editors of docId, optionally under shareId, and this client's own presence with its
 * caret. Asks more often the more there is to see, and only while the tab is visible; presence
 * is withdrawn on closing or when editing stops. `onNewer` gets each newer version once.
 */
export function useNotePresence({
  docId,
  editing,
  shareId,
  shared,
  area,
  known,
  onNewer,
  onAccess,
}: {
  docId: string | null;
  editing: boolean;
  shareId?: string;
  /** Others may open it: worth asking more often. */
  shared: boolean;
  area: RefObject<HTMLTextAreaElement | null>;
  /** When the version this client has was saved. */
  known: number;
  /** False when it cannot be taken yet: it is offered again. */
  onNewer: (newer: Newer) => boolean;
  /** What they may do with it now, asked again each time; null: it is not theirs to open. */
  onAccess?: (access: "read" | "edit" | null) => void;
}): Person[] {
  const [people, setPeople] = useState<Person[]>([]);
  const latest = useRef({ known, onNewer, onAccess });
  latest.current = { known, onNewer, onAccess };

  useEffect(() => {
    setPeople([]);
    if (!docId) return;
    let cancelled = false;
    let timer = 0;
    let told = 0;
    const where = { docId, ...(shareId ? { shareId } : {}) };
    const next = (others: number) => {
      if (cancelled) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(beat, others > 0 ? TOGETHER_MS : shared ? SHARED_MS : ALONE_MS);
    };
    const beat = async () => {
      if (document.visibilityState !== "visible") return next(0);
      const box = area.current;
      const answer = await notePresence({
        data: {
          ...where,
          editing,
          known: latest.current.known,
          ...(editing && box ? { start: box.selectionStart, end: box.selectionEnd } : {}),
        },
      }).catch(() => null);
      if (cancelled) return;
      if (answer) latest.current.onAccess?.(answer.ok ? answer.access : null);
      if (answer?.ok) {
        setPeople((now) =>
          JSON.stringify(now) === JSON.stringify(answer.people) ? now : answer.people,
        );
        if (answer.people.length > 0) live.add(docId);
        else live.delete(docId);
        const newer = answer.newer;
        if (newer && newer.updatedAt !== told && newer.updatedAt !== latest.current.known) {
          if (latest.current.onNewer(newer)) told = newer.updatedAt;
        }
      }
      next(answer?.ok ? answer.people.length : 0);
    };
    void beat();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      live.delete(docId);
      if (editing) void notePresence({ data: { ...where, editing: false } }).catch(() => undefined);
    };
  }, [docId, editing, shareId, shared, area]);

  return people;
}
