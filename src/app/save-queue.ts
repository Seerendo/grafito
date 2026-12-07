/**
 * Autosave queue for editors that save whole snapshots (drawings). Keeps the newest unsaved
 * snapshot, skips snapshots equal to the last saved one and runs saves one at a time. flush()
 * resolves only after every save started before it, and the snapshot pending when it was called,
 * have finished, so a caller can wait for the editor to be clean (before a version restore).
 * A snapshot whose save fails stays pending (unless a newer one replaced it), so "clean" always
 * means nothing unsaved is left and the next flush tries it again.
 */
export type FlushResult = "saved" | "clean" | "failed";

export type SaveQueue<T> = {
  /**
   * Queue a snapshot, built by make only when needed. Returns false when it matches the saved
   * one and nothing is pending or in flight.
   */
  offer: (key: string, make: () => T) => boolean;
  /** The snapshot waiting to be saved, if any. */
  pending: () => { key: string; value: T } | null;
  /** Whether a save request is in flight. */
  busy: () => boolean;
  /** Record a snapshot as saved without saving it (on load, or after a keepalive save). */
  markSaved: (key: string) => void;
  /** Remove and return the pending snapshot when no save is in flight and it differs from the saved one. */
  take: () => { key: string; value: T } | null;
  /** Save what is pending, after any save in flight. */
  flush: () => Promise<FlushResult>;
};

export function createSaveQueue<T>(save: (value: T) => Promise<boolean>): SaveQueue<T> {
  let saved = "";
  let waiting: { key: string; value: T } | null = null;
  let running: Promise<FlushResult> | null = null;

  const drain = async (): Promise<FlushResult> => {
    let result: FlushResult = "clean";
    while (waiting) {
      const next = waiting;
      waiting = null;
      if (next.key === saved) continue;
      let ok = false;
      try {
        ok = await save(next.value);
      } catch {
        ok = false;
      }
      if (!ok) {
        waiting ??= next;
        return "failed";
      }
      saved = next.key;
      result = "saved";
    }
    return result;
  };

  return {
    offer(key, make) {
      // While a save is in flight the saved key is about to change: queue even the saved scene,
      // or undoing back to it would be lost (the newer save lands, or fails and is retried).
      if (key === saved && !waiting && !running) return false;
      waiting = { key, value: make() };
      return true;
    },
    pending: () => waiting,
    busy: () => running !== null,
    markSaved(key) {
      saved = key;
    },
    take() {
      if (running || !waiting || waiting.key === saved) return null;
      const next = waiting;
      waiting = null;
      saved = next.key;
      return next;
    },
    flush() {
      // Start at once when idle; otherwise queue behind the save in flight.
      const next = running ? running.then(drain, drain) : drain();
      running = next;
      void next.finally(() => {
        if (running === next) running = null;
      });
      return next;
    },
  };
}
