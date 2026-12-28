import assert from "node:assert/strict";
import { test } from "node:test";
import { chosenFirst } from "../../src/app/calendar/saves.ts";

/** Boxes unticked one after another: what was asked before does not tick them again. */

const later = <T>() => {
  let done!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (done = resolve));
  return { promise, done };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("an answer asked for before a choice does not undo it", async () => {
  const { read, save } = chosenFirst();
  const kept: string[] = [];
  const keep = (answer: string) => void kept.push(answer);
  const old = later<string>();
  const reading = read(() => old.promise, keep);
  const sent = later<string>();
  const saving = save(
    () => sent.promise,
    () => read(async () => "after", keep),
  );
  // Neither the one from before, nor one asked for (by the clock, say) while it is saved.
  await read(async () => "meanwhile", keep);
  old.done("before");
  await reading;
  assert.deepEqual(kept, []);
  sent.done("saved");
  assert.equal(await saving, "saved");
  assert.deepEqual(kept, ["after"]);
});

test("two choices go in order, and it is read once, after the last", async () => {
  const { read, save } = chosenFirst();
  const did: string[] = [];
  const again = () =>
    read(
      async () => "all",
      (answer) => void did.push(answer),
    );
  const first = later<void>();
  const one = save(async () => {
    did.push("one");
    await first.promise;
  }, again);
  const two = save(async () => void did.push("two"), again);
  await settle();
  assert.deepEqual(did, ["one"]);
  first.done();
  await Promise.all([one, two]);
  assert.deepEqual(did, ["one", "two", "all"]);
});

test("one that fails neither stops the next nor leaves the reads waiting", async () => {
  const { read, save } = chosenFirst();
  const kept: number[] = [];
  const again = () =>
    read(
      async () => 1,
      (answer) => void kept.push(answer),
    );
  const bad = save(async () => Promise.reject(new Error("no")), again);
  const good = save(async () => "yes", again);
  await assert.rejects(bad, /no/);
  assert.equal(await good, "yes");
  assert.deepEqual(kept, [1]);
});
