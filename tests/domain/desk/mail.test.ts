import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEmail } from "../../../src/domain/desk/email.ts";
import {
  CUT,
  isAutomatic,
  isVerified,
  newText,
  readHeaders,
  refOf,
  titleOf,
} from "../../../src/domain/desk/mail.ts";

const FROM = "rosa@fuera.test";
const verified = (raw: string, server = "mx.x.test") =>
  isVerified(readHeaders(`From: Rosa <${FROM}>\r\n${raw}`), server, FROM);

test("one address, and nothing that could be another or a header", () => {
  assert.equal(parseEmail(" Rosa@Fuera.Test "), FROM);
  for (const bad of [
    "",
    "rosa",
    "a@b",
    "a@b.test, c@d.test",
    "a@b.test\nBcc: c@d.test",
    "<a@b.test>",
  ])
    assert.equal(parseEmail(bad), null, bad);
});

test("what a machine wrote is not a request", () => {
  const says = (raw: string, from = FROM) => isAutomatic(readHeaders(raw), from);
  for (const raw of [
    "Auto-Submitted: auto-replied",
    "Precedence: bulk",
    "List-Id: <avisos.x.test>",
    "Return-Path: <>",
    "Content-Type: multipart/report;\r\n report-type=delivery-status",
    "X-Autoreply: yes",
  ])
    assert.equal(says(raw), true, raw);
  assert.equal(says("", "MAILER-DAEMON@x.test"), true);
  assert.equal(says("Auto-Submitted: no\r\nPrecedence: normal\r\nReturn-Path: <a@b.test>"), false);
});

test("a sender is who they say only if the queue's own server says so, at the top", () => {
  const good =
    "Authentication-Results: mx.x.test; spf=pass smtp.mailfrom=fuera.test;\r\n dmarc=pass (p=NONE) header.from=fuera.test";
  assert.equal(verified(good), true);
  assert.equal(verified("Authentication-Results: mx.x.test; dkim=pass header.d=fuera.test"), true);
  assert.equal(verified(good, ""), false, "no server was given");
  assert.equal(verified(good.replace("mx.x.test", "malo.test")), false);
  // A good one below another that is not ours came with the mail.
  assert.equal(verified(`Authentication-Results: malo.test; dmarc=pass\r\n${good}`), false);
  assert.equal(verified(good.replace("dmarc=pass", "dmarc=fail")), false);
  assert.equal(verified(good.replace("header.from=fuera.test", "header.from=malo.test")), false);
  // The words of whoever sends, between quotes or parentheses.
  for (const forged of [
    'mx.x.test; spf=fail smtp.mailfrom="a; dmarc=pass header.from=fuera.test"',
    "mx.x.test; spf=fail (a; dmarc=pass header.from=fuera.test)",
    "mx.x.test; dkim=pass header.d=malo.test",
    "mx.x.test; dkim=pass header.d=uera.test",
    "mx.x.test; dmarc=passable header.from=fuera.test",
  ])
    assert.equal(verified(`Authentication-Results: ${forged}`), false, forged);
  assert.equal(verified(`From: otra@malo.test\r\n${good}`), false, "two senders");
});

test("the reference and the title of a subject", () => {
  assert.deepEqual(refOf("Re: [MPI-0042] No imprime"), { code: "MPI", number: 42 });
  assert.equal(refOf("Re: MPI-0042 No imprime"), null);
  assert.equal(titleOf("RE: Fwd: Rv:  No\r\n imprime"), "No imprime");
  assert.equal(titleOf("Re: "), "");
  assert.equal(titleOf("Reunión: mañana"), "Reunión: mañana");
});

test("of an answer, only what is new", () => {
  const quoted = `> ${CUT}\n>\n> Hola`;
  assert.equal(
    newText(`Sigue igual.\n\nEl lun, 5 ene 2027 a las 10:00, Soporte escribió:\n${quoted}`),
    "Sigue igual.",
  );
  assert.equal(
    newText(
      `Still broken\r\n\r\nOn Mon, Jan 5, 2027 at 10:00 AM Soporte\r\n<a@b.test> wrote:\r\n${quoted}`,
    ),
    "Still broken",
  );
  assert.equal(newText(`Vale\n\n${CUT}\nHola`), "Vale");
  assert.equal(newText("Gracias\n\n> Hola\n> Adiós"), "Gracias");
  // In doubt, all of it.
  assert.equal(newText("Dice:\n> esto\nY no es así"), "Dice:\n> esto\nY no es así");
  assert.equal(newText(quoted), quoted);
});
