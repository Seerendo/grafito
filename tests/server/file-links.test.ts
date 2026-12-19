import assert from "node:assert/strict";
import { test } from "node:test";
import { signedFileUrl, verifyFileUrl } from "../../src/server/file-links.ts";

/** Signed file links: valid, tampered and expired. */

process.env.BETTER_AUTH_SECRET = "secreto-de-pruebas-para-enlaces-firmados";

function params(url: string): URLSearchParams {
  return new URL(url, "http://grafito.test").searchParams;
}

test("un enlace firmado se verifica con su dueño y sin descarga", () => {
  const url = signedFileUrl("doc-1", "user-1");
  assert.deepEqual(verifyFileUrl("doc-1", params(url)), {
    ownerId: "user-1",
    download: false,
    shareId: "",
    userId: "",
  });
});

test("otro documento, otro dueño o activar la descarga invalidan la firma", () => {
  const url = signedFileUrl("doc-1", "user-1");
  assert.equal(verifyFileUrl("doc-2", params(url)), null);
  const owner = params(url);
  owner.set("o", "user-2");
  assert.equal(verifyFileUrl("doc-1", owner), null);
  const download = params(url);
  download.set("d", "1");
  assert.equal(verifyFileUrl("doc-1", download), null);
});

test("el enlace de descarga lleva su propio permiso", () => {
  const url = signedFileUrl("doc-1", "user-1", true);
  assert.deepEqual(verifyFileUrl("doc-1", params(url)), {
    ownerId: "user-1",
    download: true,
    shareId: "",
    userId: "",
  });
});

test("caducado: no vale", () => {
  const url = signedFileUrl("doc-1", "user-1");
  const expired = params(url);
  expired.set("e", String(Math.floor(Date.now() / 1000) - 10));
  assert.equal(verifyFileUrl("doc-1", expired), null);
});

test("fichas firmadas: ida y vuelta, manipulación y caducidad", async () => {
  const { readToken, signToken } = await import("../../src/server/file-links.ts");
  const { token } = signToken({ d: "doc-1", w: true }, 60);
  assert.deepEqual(
    { ...readToken<{ d: string; w: boolean }>(token), exp: 0 },
    { d: "doc-1", w: true, exp: 0 },
  );
  const [body, sig] = token.split(".");
  const forged = Buffer.from(
    JSON.stringify({ d: "doc-1", w: true, exp: Date.now() + 1e9 }),
  ).toString("base64url");
  assert.equal(readToken(`${forged}.${sig}`), null);
  // Change the first character of the signature to a different one (it may already be "x").
  const tampered = `${sig![0] === "x" ? "y" : "x"}${sig!.slice(1)}`;
  assert.equal(readToken(`${body}.${tampered}`), null);
  assert.equal(readToken(signToken({ d: "doc-1" }, -1).token), null);
});

test("un enlace emitido por un compartido lleva el compartido y no se puede quitar ni cambiar", () => {
  const url = signedFileUrl("doc-1", "user-1", false, "share-1");
  assert.deepEqual(verifyFileUrl("doc-1", params(url)), {
    ownerId: "user-1",
    download: false,
    shareId: "share-1",
    userId: "",
  });
  const without = params(url);
  without.delete("h");
  assert.equal(verifyFileUrl("doc-1", without), null);
  const other = params(url);
  other.set("h", "share-2");
  assert.equal(verifyFileUrl("doc-1", other), null);
});

test("un enlace dado a una persona no se puede pasar a otra ni dejar sin nombre", () => {
  const url = signedFileUrl("doc-1", "user-1", false, "share-1", "ana");
  assert.equal(verifyFileUrl("doc-1", params(url))?.userId, "ana");
  for (const change of [
    (given: URLSearchParams) => given.delete("u"),
    (given: URLSearchParams) => given.set("u", "luis"),
    (given: URLSearchParams) => given.set("h", "share-2"),
  ]) {
    const other = params(url);
    change(other);
    assert.equal(verifyFileUrl("doc-1", other), null);
  }
});
