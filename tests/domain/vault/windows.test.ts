import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampPosition,
  clampSize,
  frontmost,
  MIN_HEIGHT,
  MIN_WIDTH,
  nextFrame,
  parseMailPlace,
  parseWindows,
  reorder,
  resizeFrom,
  asksForPlace,
  sameTarget,
  taskbarAction,
  toFront,
  unmaximized,
  windowFor,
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

test("one window for each thing opened", () => {
  assert.ok(sameTarget({ kind: "document", docId: "a" }, { kind: "document", docId: "a" }));
  assert.ok(!sameTarget({ kind: "document", docId: "a" }, { kind: "document", docId: "b" }));
  assert.ok(
    sameTarget(
      { kind: "shared-doc", shareId: "s", docId: "a" },
      { kind: "shared-doc", shareId: "s", docId: "a" },
    ),
  );
  assert.ok(sameTarget({ kind: "trash" }, { kind: "trash" }));
  assert.ok(sameTarget(folder, folder));
  assert.ok(!sameTarget(folder, { kind: "folder", folderId: "a" }));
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

test("a window that was open goes to the place that is asked for, and stays if none is", () => {
  assert.ok(asksForPlace({ kind: "projects", work: "WEB-0004" }));
  assert.ok(asksForPlace({ kind: "calendar", view: "month" }));
  assert.ok(!asksForPlace({ kind: "projects" }));
  assert.ok(!asksForPlace({ kind: "projects", work: undefined }));
  assert.ok(!asksForPlace({ kind: "account", section: null }));
});

test("opening something already open goes to its window, also when it is behind in its history", () => {
  const inner = { kind: "folder", folderId: "a" } as const;
  const windows = [
    window("1", { view: inner, history: [folder] }),
    window("2", { view: { kind: "mail", box: "sent" } }),
  ];
  assert.deepEqual(windowFor(windows, inner), { id: "1", returns: false });
  assert.deepEqual(windowFor(windows, folder), { id: "1", returns: true });
  assert.equal(windowFor(windows, { kind: "mail" })?.id, "2");
  assert.equal(windowFor(windows, { kind: "folder", folderId: "b" }), null);
});

test("a tab dragged in the taskbar takes the place it is dropped at", () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const ids = (index: number, id = "a") => reorder(items, id, index).map((item) => item.id);
  assert.deepEqual(ids(2), ["b", "c", "a"]);
  assert.deepEqual(ids(0, "c"), ["c", "a", "b"]);
  assert.deepEqual(ids(0), ["a", "b", "c"]);
});

test("a window is resized from any border; the opposite one stays", () => {
  const start = { x: 100, y: 100, width: 600, height: 400 };
  assert.deepEqual(resizeFrom(start, "nw", -50, -40, surface), {
    x: 50,
    y: 60,
    width: 650,
    height: 440,
  });
  assert.deepEqual(resizeFrom(start, "e", 30, 999, surface), { ...start, width: 630 });
  const small = resizeFrom(start, "nw", 5000, 5000, surface);
  assert.equal(small.width, MIN_WIDTH);
  assert.equal(small.x + small.width, 700);
  assert.equal(small.y + small.height, 500);
});

test("a maximized window pulled down keeps its size, under the pointer", () => {
  const frame = { x: 10, y: 10, width: 600, height: 400 };
  assert.deepEqual(unmaximized(frame, { x: 600, y: 20 }, surface), {
    x: 300,
    y: 0,
    width: 600,
    height: 400,
  });
  const left = unmaximized(frame, { x: 0, y: 20 }, surface);
  assert.equal(left.x, 0);
});

test("a mail place keeps only short plain values", () => {
  assert.deepEqual(
    parseMailPlace({ box: "sent", folder: "<b>", account: 3, agenda: true, other: "x" }),
    { box: "sent", agenda: true },
  );
});

test("the graph is one window per vault or share, and comes back after a reload", () => {
  const own = { kind: "graph", shareId: null } as const;
  const shared = { kind: "graph", shareId: "share-1" } as const;
  assert.ok(sameTarget(own, { kind: "graph", shareId: null }));
  assert.ok(!sameTarget(own, shared));
  const { windows } = parseWindows({
    windows: [
      { id: "g1", view: own },
      { id: "g2", view: shared },
      { id: "g3", view: { kind: "graph", shareId: "<x>" } },
    ],
    order: ["g1", "g2"],
  });
  assert.deepEqual(
    windows.map((item) => item.view),
    [own, shared],
  );
});
