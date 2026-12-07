import assert from "node:assert/strict";
import { test } from "node:test";
import {
  boxActions,
  canRejectSignature,
  canRemoveBox,
  originalKey,
  placementBlocked,
  rejectPlan,
  signatureStale,
  stampLineage,
} from "../../src/domain/signature-rules.ts";

test("el dueño quita cualquier recuadro; un editor solo los pendientes", () => {
  for (const status of ["pending", "signed", "declined"]) {
    assert.equal(canRemoveBox({ status, canRequest: false, isOwner: true }), true);
  }
  assert.equal(canRemoveBox({ status: "pending", canRequest: true, isOwner: false }), true);
  assert.equal(canRemoveBox({ status: "signed", canRequest: true, isOwner: false }), false);
  assert.equal(canRemoveBox({ status: "declined", canRequest: true, isOwner: false }), false);
  assert.equal(canRemoveBox({ status: "pending", canRequest: false, isOwner: false }), false);
});

test("solo el dueño rechaza, y solo una firma respondida", () => {
  assert.equal(canRejectSignature({ status: "signed", isOwner: true }), true);
  assert.equal(canRejectSignature({ status: "declined", isOwner: true }), true);
  assert.equal(canRejectSignature({ status: "pending", isOwner: true }), false);
  assert.equal(canRejectSignature({ status: "signed", isOwner: false }), false);
});

test("una firma vigente impide otro recuadro; una desactualizada no", () => {
  assert.equal(placementBlocked([]), false);
  assert.equal(placementBlocked([{ status: "signed", stale: false }]), true);
  // After restoring a version from before the stamp, the request still reads "signed".
  assert.equal(placementBlocked([{ status: "signed", stale: true }]), false);
  assert.equal(placementBlocked([{ status: "declined", stale: false }]), false);
  assert.equal(placementBlocked([{ status: "pending", stale: false }]), false);
});

const none: ReadonlyMap<string, string> = new Map();

test("rechazar el último sello devuelve el PDF de antes", () => {
  const stamps = [{ before: "k0", after: "kA" }];
  const plan = (over: Partial<Parameters<typeof rejectPlan>[0]> = {}) =>
    rejectPlan({
      status: "signed",
      currentKey: "kA",
      stampKey: "kA",
      beforeKey: "k0",
      stamps,
      copies: none,
      ...over,
    });
  assert.equal(plan(), "revert");
  // Without the file before, or without a recorded stamp, the request is only reopened.
  assert.equal(plan({ beforeKey: null }), "reopen");
  assert.equal(plan({ stampKey: null }), "reopen");
  // A declined or pending request has no stamp to take out.
  assert.equal(plan({ status: "declined" }), "reopen");
  assert.equal(plan({ status: "pending" }), "reopen");
});

test("un sello encima obliga a rechazar primero el de arriba", () => {
  const stamps = [
    { before: "k0", after: "kA" },
    { before: "kA", after: "kB" },
  ];
  const input = { status: "signed", currentKey: "kB", stamps, copies: none };
  assert.equal(rejectPlan({ ...input, stampKey: "kA", beforeKey: "k0" }), "later");
  assert.equal(rejectPlan({ ...input, stampKey: "kB", beforeKey: "kA" }), "revert");
});

test("firmar sobre una versión restaurada no bloquea rechazar la firma anterior", () => {
  // A signs, the unsigned PDF is restored (copy r of k0), then B signs the restored PDF.
  const stamps = [
    { before: "k0", after: "kA" },
    { before: "r", after: "kB" },
  ];
  const copies = new Map([["r", "k0"]]);
  const input = { status: "signed", currentKey: "kB", stamps, copies };
  assert.equal(rejectPlan({ ...input, stampKey: "kA", beforeKey: "k0" }), "reopen");
  assert.equal(signatureStale({ ...input, stampKey: "kA", head: "kB" }), true);
  assert.equal(signatureStale({ ...input, stampKey: "kB", head: "kB" }), false);
});

test("restaurar una versión firmada conserva sus firmas", () => {
  // Restoring kA copies it under r2: A's stamp is still in the PDF and can be reverted.
  const stamps = [{ before: "k0", after: "kA" }];
  const copies = new Map([
    ["r1", "k0"],
    ["r2", "kA"],
  ]);
  const input = { status: "signed", currentKey: "r2", stamps, copies, stampKey: "kA" };
  assert.equal(signatureStale({ ...input, head: "kA" }), false);
  assert.equal(rejectPlan({ ...input, beforeKey: "k0" }), "revert");
  assert.equal(signatureStale({ ...input, currentKey: "r1", head: "kA" }), true);
});

test("tras revertir un sello, el de debajo se puede rechazar y un reintento solo reabre", () => {
  // B reverted: the PDF before it came back as copy c of kA.
  const stamps = [
    { before: "k0", after: "kA" },
    { before: "kA", after: "kB" },
  ];
  const copies = new Map([["c", "kA"]]);
  const input = { status: "signed", currentKey: "c", stamps, copies };
  assert.equal(rejectPlan({ ...input, stampKey: "kA", beforeKey: "k0" }), "revert");
  // A retry for B (whose request update failed) must not ask to reject A first.
  assert.equal(rejectPlan({ ...input, stampKey: "kB", beforeKey: "kA" }), "reopen");
});

test("el linaje sigue copias y sellos y no se cuelga con ciclos", () => {
  const stamps = [{ before: "k0", after: "kA" }];
  assert.deepEqual([...stampLineage("kA", stamps, none)], ["kA", "k0"]);
  const loop = new Map([
    ["x", "y"],
    ["y", "x"],
  ]);
  assert.equal(originalKey("x", loop), "x");
  assert.ok(stampLineage("x", stamps, loop).has("x"));
});

test("las firmas de antes del registro de sellos usan el último PDF estampado", () => {
  const base = { status: "signed", stampKey: null, stamps: [], copies: none };
  assert.equal(signatureStale({ ...base, currentKey: "k1", head: "k1" }), false);
  assert.equal(signatureStale({ ...base, currentKey: "k2", head: "k1" }), true);
  assert.equal(signatureStale({ ...base, currentKey: "k2", head: "" }), false);
  assert.equal(signatureStale({ ...base, status: "pending", currentKey: "k2", head: "k1" }), false);
});

test("los botones de cada recuadro", () => {
  const owner = { canPlace: true, isOwner: true };
  const editor = { canPlace: true, isOwner: false };
  const reader = { canPlace: false, isOwner: false };
  assert.deepEqual(boxActions({ status: "signed", mine: false }, owner), {
    sign: false,
    decline: false,
    remove: true,
    reject: true,
  });
  assert.deepEqual(boxActions({ status: "signed", mine: false }, editor), {
    sign: false,
    decline: false,
    remove: false,
    reject: false,
  });
  assert.deepEqual(boxActions({ status: "pending", mine: true }, reader), {
    sign: true,
    decline: true,
    remove: false,
    reject: false,
  });
  assert.deepEqual(boxActions({ status: "pending", mine: false }, editor), {
    sign: false,
    decline: false,
    remove: true,
    reject: false,
  });
});
