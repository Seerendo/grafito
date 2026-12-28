/**
 * What is chosen here is on screen at once and saved after. An answer asked for before that does
 * not know it, and would undo it on screen: while something is being saved, only what is read
 * after the last one counts. They are saved in the order they were chosen.
 */
export function chosenFirst() {
  let saving = 0;
  let latest = 0;
  let before: Promise<unknown> = Promise.resolve();
  return {
    /** Asks, and keeps the answer if nothing was asked or chosen after it. */
    async read<T>(ask: () => Promise<T>, keep: (answer: T) => void): Promise<void> {
      const mine = ++latest;
      const answer = await ask();
      if (mine === latest && !saving) keep(answer);
    },
    /** Saves, and reads again if it was the last one waiting. */
    async save<T>(send: () => Promise<T>, again: () => Promise<void>): Promise<T> {
      saving++;
      latest++;
      const sent = before.then(send);
      before = sent.catch(() => null);
      try {
        return await sent;
      } finally {
        if (--saving === 0) await again();
      }
    },
  };
}
