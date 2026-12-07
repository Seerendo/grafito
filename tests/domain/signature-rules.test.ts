import assert from "node:assert/strict";
import { test } from "node:test";
import {
  boxActions,
  canRejectSignature,
  canRemoveBox,
  placementBlocked,
  rejectPlan,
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

const plan = (over: Partial<Parameters<typeof rejectPlan>[0]> = {}) =>
  rejectPlan({
    status: "signed",
    currentKey: "k2",
    stampKey: "k2",
    beforeKey: "k1",
    otherStampKeys: [],
    ...over,
  });

test("rechazar el último sello devuelve el PDF de antes", () => {
  assert.equal(plan(), "revert");
});

test("sin el PDF de antes, o sin sello registrado, solo se reabre", () => {
  assert.equal(plan({ beforeKey: null }), "reopen");
  assert.equal(plan({ stampKey: null }), "reopen");
});

test("tras restaurar una versión el archivo no se toca", () => {
  // Restoring copies the old bytes under a new key, so the current key matches no stamp.
  assert.equal(plan({ currentKey: "k3" }), "reopen");
});

test("un sello posterior obliga a rechazar primero el de encima", () => {
  assert.equal(plan({ currentKey: "k4", otherStampKeys: ["k4"] }), "later");
});

test("una firma rechazada o pendiente no tiene sello que quitar", () => {
  assert.equal(plan({ status: "declined" }), "reopen");
  assert.equal(plan({ status: "pending" }), "reopen");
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
