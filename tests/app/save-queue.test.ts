import assert from "node:assert/strict";
import { test } from "node:test";
import { createSaveQueue } from "../../src/app/save-queue.ts";

/** A save that stays in flight until release() is called. */
function gatedSave() {
  const saved: string[] = [];
  let release = () => {};
  const save = (value: string) =>
    new Promise<boolean>((resolve) => {
      release = () => {
        saved.push(value);
        resolve(true);
      };
    });
  return { saved, save, release: () => release() };
}

test("flush waits for the save in flight and then saves the newer snapshot", async () => {
  const gate = gatedSave();
  const queue = createSaveQueue(gate.save);
  queue.markSaved("v0");
  assert.equal(
    queue.offer("v1", () => "scene 1"),
    true,
  );
  const first = queue.flush();
  // A change arrives while the first save is in flight; a restore then asks for a clean editor.
  queue.offer("v2", () => "scene 2");
  let clean = false;
  const beforeRestore = queue.flush().then((result) => {
    clean = true;
    return result;
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  assert.equal(clean, false, "must not resolve while a save is in flight");
  gate.release();
  await settle();
  assert.equal(clean, false, "must wait for the snapshot pending when it was called");
  gate.release();
  assert.equal(await first, "saved");
  await beforeRestore;
  assert.equal(clean, true);
  assert.deepEqual(gate.saved, ["scene 1", "scene 2"]);
  assert.equal(queue.pending(), null);
  assert.equal(queue.busy(), false);
  // Nothing is left to write over a restored version.
  assert.equal(await queue.flush(), "clean");
  assert.deepEqual(gate.saved, ["scene 1", "scene 2"]);
});

test("an unchanged scene is not queued nor serialized", async () => {
  let serialized = 0;
  const queue = createSaveQueue(async () => true);
  queue.markSaved("v1");
  assert.equal(
    queue.offer("v1", () => {
      serialized += 1;
      return "same";
    }),
    false,
  );
  assert.equal(serialized, 0);
  assert.equal(await queue.flush(), "clean");
});

test("a change back to the saved scene is skipped", async () => {
  const saved: string[] = [];
  const queue = createSaveQueue(async (value: string) => {
    saved.push(value);
    return true;
  });
  queue.markSaved("v1");
  queue.offer("v2", () => "two");
  queue.offer("v1", () => "one");
  assert.equal(await queue.flush(), "clean");
  assert.deepEqual(saved, []);
});

test("a failed or throwing save reports failure and later flushes still run", async () => {
  let attempt = 0;
  const queue = createSaveQueue(async () => {
    attempt += 1;
    if (attempt === 1) return false;
    if (attempt === 2) throw new Error("network");
    return true;
  });
  queue.offer("a", () => "a");
  assert.equal(await queue.flush(), "failed");
  queue.offer("b", () => "b");
  assert.equal(await queue.flush(), "failed");
  queue.offer("c", () => "c");
  assert.equal(await queue.flush(), "saved");
});

test("take hands the pending snapshot over only while no save is in flight", async () => {
  const gate = gatedSave();
  const queue = createSaveQueue(gate.save);
  queue.offer("a", () => "a");
  const running = queue.flush();
  await Promise.resolve();
  queue.offer("b", () => "b");
  assert.equal(queue.take(), null);
  gate.release();
  await new Promise((resolve) => setImmediate(resolve));
  gate.release();
  await running;
  queue.offer("c", () => "c");
  assert.deepEqual(queue.take(), { key: "c", value: "c" });
  assert.equal(
    queue.offer("c", () => "c"),
    false,
    "taken snapshot counts as saved",
  );
});

test("a failed snapshot stays pending, so a flush chained behind it does not report clean", async () => {
  const outcomes = [true, false, false];
  const saved: string[] = [];
  let release = () => {};
  const queue = createSaveQueue(
    (value: string) =>
      new Promise<boolean>((resolve) => {
        release = () => {
          const ok = outcomes.shift() ?? true;
          if (ok) saved.push(value);
          resolve(ok);
        };
      }),
  );
  queue.offer("a", () => "a");
  const first = queue.flush();
  queue.offer("b", () => "b");
  const chained = queue.flush();
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  release(); // "a" saved
  await settle();
  release(); // "b" fails
  assert.equal(await first, "failed");
  await settle();
  release(); // the chained flush retries "b" and fails again
  assert.equal(await chained, "failed");
  assert.deepEqual(queue.pending(), { key: "b", value: "b" });
  const retry = queue.flush();
  release(); // "b" saved
  assert.equal(await retry, "saved");
  assert.deepEqual(saved, ["a", "b"]);
  assert.equal(queue.pending(), null);
});

test("a newer snapshot wins over a failed one", async () => {
  let fail = true;
  let release = () => {};
  const saved: string[] = [];
  const queue = createSaveQueue(
    (value: string) =>
      new Promise<boolean>((resolve) => {
        release = () => {
          if (!fail) saved.push(value);
          resolve(!fail);
        };
      }),
  );
  queue.offer("a", () => "a");
  const first = queue.flush();
  queue.offer("b", () => "b");
  release(); // "a" fails while "b" waits
  assert.equal(await first, "failed");
  assert.deepEqual(queue.pending(), { key: "b", value: "b" });
  fail = false;
  const next = queue.flush();
  release();
  assert.equal(await next, "saved");
  assert.deepEqual(saved, ["b"]);
});

for (const outcome of [true, false]) {
  test(`undoing back to the saved scene during a save that ${outcome ? "succeeds" : "fails"} saves the saved scene`, async () => {
    let ok = outcome;
    let release = () => {};
    const saved: string[] = [];
    const queue = createSaveQueue(
      (value: string) =>
        new Promise<boolean>((resolve) => {
          release = () => {
            if (ok) saved.push(value);
            resolve(ok);
          };
        }),
    );
    queue.markSaved("A");
    queue.offer("B", () => "B");
    const first = queue.flush();
    // Back to A while B is being saved: it must still be queued.
    assert.equal(
      queue.offer("A", () => "A"),
      true,
    );
    release();
    await new Promise((resolve) => setImmediate(resolve));
    if (outcome) {
      release(); // B landed, so A has to be written over it
      assert.equal(await first, "saved");
      assert.deepEqual(saved, ["B", "A"]);
    } else {
      // B failed and is not retried: A, already saved, is what stays pending.
      assert.equal(await first, "failed");
      assert.deepEqual(queue.pending(), { key: "A", value: "A" });
      ok = true;
      assert.equal(await queue.flush(), "clean");
      assert.deepEqual(saved, []);
    }
  });
}
