import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backUp,
  conversationNumber,
  fromBase64,
  isUnsigned,
  makeCode,
  makeKey,
  makePair,
  MAX_SEALED,
  openText,
  readCode,
  restore,
  sealText,
  toBase64,
  unwrap,
  useKey,
  wrap,
} from "../../src/domain/chat-crypto.ts";

const of = { conversationId: "c", id: "m", authorId: "ana", epoch: 1 };

test("la clave de una conversación solo la abre la persona para quien se cerró", async () => {
  const [ana, luis] = [await makePair(), await makePair()];
  const key = makeKey();
  const wrapped = await wrap(key, ana.publicKey, "c", 1, null);
  assert.deepEqual(await unwrap({ conversationId: "c", epoch: 1, wrapped }, ana), {
    raw: key,
    from: null,
  });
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
  const wrapped = await wrap(key, pair.publicKey, "c", 1, null);
  assert.deepEqual(await unwrap({ conversationId: "c", epoch: 1, wrapped }, back!), {
    raw: key,
    from: null,
  });
  assert.equal(await restore(backup, pair.publicKey, makeCode()), null);
  assert.equal(await restore(backup, pair.publicKey, "corto"), null);
  assert.equal(readCode("OIL0-".repeat(7)), "0110".repeat(7));
});

test("quién entregó una clave no se puede inventar", async () => {
  const [ana, luis, server] = [await makePair(), await makePair(), await makePair()];
  const key = makeKey();
  const wrapped = await wrap(key, luis.publicKey, "c", 1, ana);
  const sealed = { conversationId: "c", epoch: 1, wrapped };
  assert.deepEqual(await unwrap(sealed, luis), { raw: key, from: ana.publicKey });
  assert.equal(isUnsigned(wrapped), false);
  assert.equal(isUnsigned(await wrap(key, luis.publicKey, "c", 1, null)), true);
  await assert.rejects(unwrap(sealed, server));
  await assert.rejects(unwrap({ ...sealed, epoch: 2 }, luis));
  // One made without the private half of Ana, saying that it is hers.
  const own = { ...server, publicKey: ana.publicKey };
  await assert.rejects(
    unwrap({ ...sealed, wrapped: await wrap(key, luis.publicKey, "c", 1, own) }, luis),
  );
  const bytes = fromBase64(await wrap(key, luis.publicKey, "c", 1, server));
  bytes.set(fromBase64(ana.publicKey), 65);
  await assert.rejects(unwrap({ ...sealed, wrapped: toBase64(bytes) }, luis));
});

test("el número es el mismo para todos, y otro con otra persona o con otra clave", async () => {
  const [ana, luis, eva] = [(await makePair()).publicKey, (await makePair()).publicKey, "eva"];
  const key = makeKey();
  const number = await conversationNumber("c", [ana, luis], key);
  assert.match(number, /^(\d{5} ){11}\d{5}$/);
  assert.equal(await conversationNumber("c", [luis, ana, luis], key), number);
  for (const other of [
    conversationNumber("c", [ana, luis, eva], key),
    conversationNumber("c", [ana, eva], key),
    conversationNumber("c", [ana, luis], makeKey()),
    conversationNumber("d", [ana, luis], key),
  ])
    assert.notEqual(await other, number);
});
