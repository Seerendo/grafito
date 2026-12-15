import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampPosition,
  clampSize,
  frontmost,
  MIN_HEIGHT,
  MIN_WIDTH,
  nextFrame,
  parseWindows,
  sameTarget,
  taskbarAction,
  toFront,
  type DesktopWindow,
} from "../../../src/domain/vault/windows.ts";

const surface = { width: 1200, height: 800 };
const folder = { kind: "folder", folderId: null } as const;

const window = (id: string, extra: Partial<DesktopWindow> = {}): DesktopWindow => ({
  id,
  view: folder,
  history: [],
  x: 0,
  y: 0,
  width: 600,
  height: 400,
  minimized: false,
  maximized: false,
  ...extra,
});

test("new windows cascade and fit the surface; documents open larger", () => {
  const first = nextFrame(0, surface, folder);
  const second = nextFrame(1, surface, folder);
  assert.equal(second.x - first.x, 32);
  assert.equal(second.y - first.y, 32);
  assert.ok(first.x + first.width <= surface.width);
  const document = nextFrame(0, surface, { kind: "document", docId: "a" });
  assert.ok(document.width > first.width && document.height > first.height);
  // Far down the cascade it wraps instead of leaving the surface.
  const late = nextFrame(40, surface, folder);
  assert.ok(late.x + late.width <= surface.width && late.y + late.height <= surface.height);
  // A tiny surface: the window takes all of it.
  const tiny = nextFrame(3, { width: 300, height: 200 }, folder);
  assert.deepEqual(tiny, { x: 0, y: 0, width: 300, height: 200 });
});

test("a moved window keeps its title bar on the surface", () => {
  assert.deepEqual(clampPosition({ x: -900, y: -50, width: 600, height: 400 }, surface), {
    x: -504,
    y: 0,
    width: 600,
    height: 400,
  });
  assert.equal(clampPosition({ x: 5000, y: 5000, width: 600, height: 400 }, surface).x, 1104);
  assert.equal(clampPosition({ x: 5000, y: 5000, width: 600, height: 400 }, surface).y, 760);
});

test("a resized window stays between the minimum and the surface's edges", () => {
  assert.deepEqual(clampSize({ x: 100, y: 100, width: 10, height: 10 }, surface), {
    x: 100,
    y: 100,
    width: MIN_WIDTH,
    height: MIN_HEIGHT,
  });
  assert.deepEqual(clampSize({ x: 100, y: 100, width: 5000, height: 5000 }, surface), {
    x: 100,
    y: 100,
    width: 1100,
    height: 700,
  });
});

test("order, focus and the taskbar", () => {
  assert.deepEqual(toFront(["a", "b", "c"], "a"), ["b", "c", "a"]);
  const windows = [window("a"), window("b", { minimized: true }), window("c")];
  assert.equal(frontmost(windows, ["a", "c", "b"]), "c");
  assert.equal(frontmost([window("b", { minimized: true })], ["b"]), null);
  assert.equal(taskbarAction(window("c"), "c"), "minimize");
  assert.equal(taskbarAction(window("a"), "c"), "restore");
  assert.equal(taskbarAction(window("c", { minimized: true }), "c"), "restore");
});

test("one window per document; folders may open twice", () => {
  assert.ok(sameTarget({ kind: "document", docId: "a" }, { kind: "document", docId: "a" }));
  assert.ok(!sameTarget({ kind: "document", docId: "a" }, { kind: "document", docId: "b" }));
  assert.ok(
    sameTarget(
      { kind: "shared-doc", shareId: "s", docId: "a" },
      { kind: "shared-doc", shareId: "s", docId: "a" },
    ),
  );
  assert.ok(sameTarget({ kind: "trash" }, { kind: "trash" }));
  assert.ok(!sameTarget(folder, folder));
});

test("windows read back from storage keep only what is well formed", () => {
  const { windows, order } = parseWindows({
    windows: [
      { id: "w1", view: { kind: "document", docId: "doc-1" }, x: 10, y: 20, width: 50, height: 9 },
      { id: "w2", view: { kind: "document", docId: "<img src=x>" } },
      { id: "w3", view: { kind: "nope" } },
      { id: "w1", view: { kind: "trash" } },
      {
        id: "w4",
        view: { kind: "folder", folderId: null },
        history: [{ kind: "folder", folderId: "p1" }, { kind: "bad" }],
        minimized: true,
      },
    ],
    order: ["w4", "zz", "w4"],
  });
  assert.deepEqual(
    windows.map((item) => item.id),
    ["w1", "w4"],
  );
  assert.equal(windows[0]!.width, MIN_WIDTH);
  assert.equal(windows[0]!.height, MIN_HEIGHT);
  assert.deepEqual(windows[1]!.history, [{ kind: "folder", folderId: "p1" }]);
  assert.equal(windows[1]!.minimized, true);
  assert.deepEqual(order, ["w1", "w4"]);
  assert.deepEqual(parseWindows(null), { windows: [], order: [] });
  assert.deepEqual(parseWindows({ windows: "x" }), { windows: [], order: [] });
});
