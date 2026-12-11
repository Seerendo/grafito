import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canvasScale,
  clampZoom,
  destPlace,
  namedActionPage,
  pinchZoom,
  resolveDest,
  safeExternalUrl,
  stepZoom,
  wheelZoom,
  zoomPercent,
  ZOOM_MAX,
  ZOOM_MIN,
  type DestSource,
} from "../../../src/domain/vault/pdf-nav.ts";

test("zoom stays between its limits", () => {
  assert.equal(clampZoom(10), ZOOM_MAX);
  assert.equal(clampZoom(0.01), ZOOM_MIN);
  assert.equal(clampZoom(Number.NaN), 1);
  assert.equal(clampZoom(1.3), 1.3);
});

test("steps go to the next level and stop at the ends", () => {
  assert.equal(stepZoom(1, 1), 1.1);
  assert.equal(stepZoom(1, -1), 0.9);
  assert.equal(stepZoom(1.17, 1), 1.25);
  assert.equal(stepZoom(1.17, -1), 1.1);
  assert.equal(stepZoom(ZOOM_MAX, 1), ZOOM_MAX);
  assert.equal(stepZoom(ZOOM_MIN, -1), ZOOM_MIN);
});

test("wheel up zooms in, down zooms out, proportionally", () => {
  const notchIn = wheelZoom(1, -100);
  const notchOut = wheelZoom(1, 100);
  assert.ok(notchIn > 1.15 && notchIn < 1.3, `one notch in: ${notchIn}`);
  assert.ok(Math.abs(notchIn * notchOut - 1) < 1e-9, "in and out cancel");
  // Lines count as 16 px: three lines are about half a notch.
  assert.ok(Math.abs(wheelZoom(1, -3, 1) - wheelZoom(1, -48)) < 1e-9);
  // A huge delta is bounded, and the result is clamped.
  assert.ok(wheelZoom(1, -100_000) <= 2.02);
  assert.equal(wheelZoom(ZOOM_MAX, -100), ZOOM_MAX);
  assert.equal(wheelZoom(1.5, 0), 1.5);
  // Small trackpad deltas zoom a little.
  const pinch = wheelZoom(1, -4);
  assert.ok(pinch > 1 && pinch < 1.02);
});

test("pinch scales with the finger distance", () => {
  assert.equal(pinchZoom(1, 100, 200), 2);
  assert.equal(pinchZoom(2, 100, 50), 1);
  assert.equal(pinchZoom(1, 0, 50), 1);
  assert.equal(pinchZoom(1, 100, 10_000), ZOOM_MAX);
});

test("percent label", () => {
  assert.equal(zoomPercent(1), 100);
  assert.equal(zoomPercent(1.234), 123);
  assert.equal(zoomPercent(9), 400);
});

test("canvas scale keeps the screen's ratio until the canvas gets too big", () => {
  assert.equal(canvasScale(800, 1100, 2), 2);
  assert.equal(canvasScale(800, 1100, 0), 1);
  const big = canvasScale(4000, 5600, 2);
  assert.ok(big < 2);
  assert.ok(4000 * big * 5600 * big <= 2 ** 25 + 1);
});

const ref = (num: number) => ({ num, gen: 0 });

test("explicit destinations: coordinates by fit mode", () => {
  assert.deepEqual(destPlace([ref(1), { name: "XYZ" }, 72, 700, 0]), { x: 72, y: 700 });
  assert.deepEqual(destPlace([ref(1), { name: "XYZ" }, null, 500, null]), { x: null, y: 500 });
  assert.deepEqual(destPlace([ref(1), { name: "Fit" }]), { x: null, y: null });
  assert.deepEqual(destPlace([ref(1), { name: "FitB" }]), { x: null, y: null });
  assert.deepEqual(destPlace([ref(1), { name: "FitH" }, 640]), { x: null, y: 640 });
  assert.deepEqual(destPlace([ref(1), { name: "FitBH" }, 600]), { x: null, y: 600 });
  assert.deepEqual(destPlace([ref(1), { name: "FitV" }, 30]), { x: 30, y: null });
  assert.deepEqual(destPlace([ref(1), { name: "FitR" }, 10, 20, 300, 400]), { x: 10, y: 400 });
  assert.deepEqual(destPlace([ref(1)]), { x: null, y: null });
});

/** A document of five pages whose page objects are refs 10..14, with one named destination. */
function fakeDoc(): DestSource {
  return {
    numPages: 5,
    async getDestination(id: string) {
      return id === "chapter-2" ? [ref(12), { name: "XYZ" }, 0, 520, null] : null;
    },
    async getPageIndex(page: never) {
      const index = (page as { num: number }).num - 10;
      if (index < 0 || index > 4) throw new Error("Invalid pageIndex request.");
      return index;
    },
  };
}

test("named destination resolves through the document", async () => {
  assert.deepEqual(await resolveDest(fakeDoc(), "chapter-2"), { page: 3, x: 0, y: 520 });
  assert.equal(await resolveDest(fakeDoc(), "nowhere"), null);
});

test("explicit destination with a page reference or a page index", async () => {
  assert.deepEqual(await resolveDest(fakeDoc(), [ref(14), { name: "FitH" }, 300]), {
    page: 5,
    x: null,
    y: 300,
  });
  assert.deepEqual(await resolveDest(fakeDoc(), [1, { name: "Fit" }]), {
    page: 2,
    x: null,
    y: null,
  });
});

test("destinations outside the document resolve to nothing", async () => {
  assert.equal(await resolveDest(fakeDoc(), [ref(99), { name: "Fit" }]), null);
  assert.equal(await resolveDest(fakeDoc(), [7, { name: "Fit" }]), null);
  assert.equal(await resolveDest(fakeDoc(), []), null);
  assert.equal(await resolveDest(fakeDoc(), null), null);
  assert.equal(await resolveDest(fakeDoc(), ["x", { name: "Fit" }]), null);
});

test("named navigation actions", () => {
  assert.equal(namedActionPage("NextPage", 2, 5), 3);
  assert.equal(namedActionPage("PrevPage", 2, 5), 1);
  assert.equal(namedActionPage("PrevPage", 1, 5), null);
  assert.equal(namedActionPage("FirstPage", 4, 5), 1);
  assert.equal(namedActionPage("LastPage", 1, 5), 5);
  assert.equal(namedActionPage("Print", 1, 5), null);
});

test("external links: only web and mail", () => {
  assert.equal(safeExternalUrl("https://example.com/a?b=1"), "https://example.com/a?b=1");
  assert.equal(safeExternalUrl("mailto:a@example.com"), "mailto:a@example.com");
  assert.equal(safeExternalUrl("javascript:alert(1)"), null);
  assert.equal(safeExternalUrl("file:///etc/passwd"), null);
  assert.equal(safeExternalUrl("not a url"), null);
  assert.equal(safeExternalUrl(undefined), null);
});
