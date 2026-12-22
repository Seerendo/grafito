import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backUp,
  makeCode,
  makeKey,
  makePair,
  MAX_SEALED,
  openText,
  readCode,
  restore,
  sealText,
  unwrap,
  useKey,
  wrap,
} from "../../src/domain/chat-crypto.ts";

const of = { conversationId: "c", id: "m", authorId: "ana", epoch: 1 };

test("la clave de una conversación solo la abre la persona para quien se cerró", async () => {
  const [ana, luis] = [await makePair(), await makePair()];
  const key = makeKey();
  const wrapped = await wrap(key, ana.publicKey, "c", 1);
  assert.deepEqual(await unwrap({ conversationId: "c", epoch: 1, wrapped }, ana), key);
  await assert.rejects(unwrap({ conversationId: "c", epoch: 1, wrapped }, luis));
  await assert.rejects(unwrap({ conversationId: "otra", epoch: 1, wrapped }, ana));
  await assert.rejects(unwrap({ conversationId: "c", epoch: 2, wrapped }, ana));
});

test("un texto no se abre cambiado, movido ni a nombre de otra persona", async () => {
  const key = await useKey(makeKey());
  const sealed = await sealText(key, "Hola 👋 ñ", of);
  assert.equal(await openText(key, sealed, of), "Hola 👋 ñ");
  assert.notEqual(await sealText(key, "Hola 👋 ñ", of), sealed, "dos iguales no se parecen");
  await assert.rejects(openText(await useKey(makeKey()), sealed, of));
  for (const other of [{ id: "x" }, { authorId: "luis" }, { conversationId: "d" }, { epoch: 2 }])
    await assert.rejects(openText(key, sealed, { ...of, ...other }));
  assert.equal(await openText(key, sealed, { ...of, authorId: null }), "Hola 👋 ñ", "sin cuenta");
  const broken = `${sealed.slice(0, -6)}${sealed.at(-6) === "A" ? "B" : "A"}${sealed.slice(-5)}`;
  await assert.rejects(openText(key, broken, of));
  // The longest message, of the letters that take most room, still fits.
  assert.ok((await sealText(key, "漢".repeat(8000), of)).length <= MAX_SEALED);
});

test("el código de recuperación devuelve la clave, y otro no", async () => {
  const pair = await makePair();
  const code = makeCode();
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{4}$/);
  const backup = await backUp(pair, code);
  const back = await restore(backup, pair.publicKey, ` ${code.toLowerCase().replaceAll("-", " ")}`);
  const key = makeKey();
  const wrapped = await wrap(key, pair.publicKey, "c", 1);
  assert.deepEqual(await unwrap({ conversationId: "c", epoch: 1, wrapped }, back!), key);
  assert.equal(await restore(backup, pair.publicKey, makeCode()), null);
  assert.equal(await restore(backup, pair.publicKey, "corto"), null);
  assert.equal(readCode("OIL0-".repeat(7)), "0110".repeat(7));
});
