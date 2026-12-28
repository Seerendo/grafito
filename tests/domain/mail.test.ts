import assert from "node:assert/strict";
import { test } from "node:test";
import { checkTarget, classifyIp, hostListed } from "../../src/domain/mail/hosts.ts";
import {
  decodeCursor,
  encodeCursor,
  folderNameError,
  folderPlan,
  headerValue,
  messageHeader,
  modseqStep,
  renamedPath,
  recipientChanges,
  htmlToText,
  messageMarkdown,
  riskyAttachment,
  safeFileName,
  snippetOf,
  specialUseOf,
  threadKey,
  vanished,
} from "../../src/domain/mail/message.ts";
import {
  backoffMs,
  domainAllowed,
  historyDays,
  parseMailPolicy,
  widerHistory,
  syncInterval,
} from "../../src/domain/mail/policy.ts";
import { swapSignature, withSignature } from "../../src/domain/mail/compose.ts";

/** The email module's pure rules: policy, where IMAP may connect, folders, archiving, cursors. */

test("la política se completa y se acota", () => {
  const policy = parseMailPolicy({
    concurrency: 9999,
    minIntervalSeconds: 5,
    providers: ["imap", "otro"],
    domains: [" UNI.edu ", "uni.edu"],
  });
  assert.equal(policy.concurrency, 64);
  assert.equal(policy.minIntervalSeconds, 60);
  assert.deepEqual(policy.providers, ["imap"]);
  assert.deepEqual(policy.domains, ["uni.edu"]);
  assert.equal(parseMailPolicy(null).defaultIntervalSeconds, 300);
  assert.equal(syncInterval(policy, 10), 60);
  assert.equal(syncInterval(parseMailPolicy({}), undefined), 300);
  assert.equal(historyDays(parseMailPolicy({ maxHistoryDays: 10 }), 365), 10);
  assert.equal(historyDays(parseMailPolicy({}), 0), 0, "all of it by default");
  assert.equal(historyDays(parseMailPolicy({}), 90), 90);
  assert.equal(widerHistory(30, 0), true);
  assert.equal(widerHistory(30, 90), true);
  assert.equal(widerHistory(90, 30), false);
  assert.equal(widerHistory(0, 30), false);
  assert.equal(domainAllowed(policy, "ana@uni.edu"), true);
  assert.equal(domainAllowed(policy, "ana@fac.uni.edu"), true);
  assert.equal(domainAllowed(policy, "ana@otro.org"), false);
});

test("el reintento crece con jitter y respeta Retry-After", () => {
  assert.ok(backoffMs(1, 0) >= 15_000 && backoffMs(1, 1) <= 30_000);
  assert.ok(backoffMs(5, 1) <= 30_000 * 16);
  assert.equal(backoffMs(20, 1), 60 * 60 * 1000);
  assert.equal(backoffMs(1, 0, 120_000), 120_000);
});

test("SSRF: loopback, enlace local, metadatos y servicios internos nunca; red privada solo con perfil", () => {
  assert.equal(classifyIp("127.0.0.1"), "loopback");
  assert.equal(classifyIp("::1"), "loopback");
  assert.equal(classifyIp("169.254.169.254"), "metadata");
  assert.equal(classifyIp("::ffff:169.254.169.254"), "metadata");
  assert.equal(classifyIp("::ffff:a9fe:a9fe"), "metadata");
  assert.equal(classifyIp("fd00:ec2::254"), "metadata");
  assert.equal(classifyIp("10.1.2.3"), "private");
  assert.equal(classifyIp("192.168.0.10"), "private");
  assert.equal(classifyIp("fd12:3456::1"), "private");
  assert.equal(classifyIp("8.8.8.8"), "public");
  const target = (host: string, addresses: string[], trusted = false, port = 993) =>
    checkTarget({ host, port, addresses, trusted });
  assert.equal(target("imap.gmail.com", ["142.250.0.109"]).ok, true);
  assert.equal(target("mail.uni.edu", ["10.0.0.5"]).ok, false);
  assert.equal(target("mail.uni.edu", ["10.0.0.5"], true).ok, true);
  // A name that resolves to loopback or metadata is refused even when trusted (DNS rebinding).
  assert.equal(target("mail.uni.edu", ["127.0.0.1"], true).ok, false);
  assert.equal(target("evil.example", ["93.184.216.34", "169.254.169.254"]).ok, false);
  assert.equal(target("postgres", ["172.18.0.2"], true).ok, false);
  assert.equal(target("imap.gmail.com", ["142.250.0.109"], false, 22).ok, false);
  assert.equal(target("imap.gmail.com", ["142.250.0.109"], false, 143).ok, true);
  // Sending: SMTP submission ports only, the same address rules.
  const smtp = (host: string, addresses: string[], port: number, trusted = false) =>
    checkTarget({ host, port, addresses, trusted, service: "smtp" });
  assert.equal(smtp("smtp.gmail.com", ["142.250.0.108"], 587).ok, true);
  assert.equal(smtp("smtp.gmail.com", ["142.250.0.108"], 465).ok, true);
  assert.equal(smtp("smtp.gmail.com", ["142.250.0.108"], 25).ok, false);
  assert.equal(smtp("smtp.gmail.com", ["142.250.0.108"], 993).ok, false);
  assert.equal(smtp("relay.uni.edu", ["10.0.0.9"], 587).ok, false);
  assert.equal(smtp("relay.uni.edu", ["10.0.0.9"], 587, true).ok, true);
  assert.equal(smtp("relay.uni.edu", ["169.254.169.254"], 587, true).ok, false);
  assert.equal(hostListed("mail.uni.edu", ["*.uni.edu"]), true);
  assert.equal(hostListed("uni.edu", ["*.uni.edu"]), false);
  assert.equal(hostListed("evil-uni.edu", ["*.uni.edu"]), false);
});

test("los roles de carpeta salen de lo que declara el servidor y, si no, del nombre", () => {
  assert.equal(specialUseOf("INBOX", null), "inbox");
  assert.equal(specialUseOf("Cosas", "\\Sent"), "sent");
  assert.equal(specialUseOf("Elementos enviados", null), "sent");
  assert.equal(specialUseOf("INBOX/Spam", null, "/"), "junk");
  assert.equal(specialUseOf("Proyectos/2026", null), "");
});

test("text from HTML costs the same however badly it is written", () => {
  const started = Date.now();
  for (const bad of ["<script>", "<", "<style ", "<head><", "</script "])
    htmlToText(bad.repeat(400_000));
  assert.ok(Date.now() - started < 5000, "in one pass");
  assert.equal(htmlToText("a<br/>b<SCRIPT>no</Script >c<header>d</header>"), "a\nb c d");
  assert.equal(htmlToText("2 < 3 y &#99999999999999999999;"), "2 < 3 y &#99999999999999999999;");
});

test("texto, fragmento y nombres de archivo seguros", () => {
  assert.equal(
    htmlToText("<p>Hola&nbsp;<b>Ana</b></p><script>x()</script><p>Fin</p>"),
    "Hola Ana\nFin",
  );
  assert.equal(snippetOf("> citado\nTexto nuevo\n> más"), "Texto nuevo");
  assert.equal(safeFileName("../../etc/passwd"), "passwd");
  assert.equal(safeFileName("..\\..\\win.ini"), "win.ini");
  assert.equal(safeFileName("CON"), "adjunto");
  assert.equal(safeFileName("a\u0000b.pdf"), "ab.pdf");
  assert.ok(safeFileName(`${"x".repeat(300)}.pdf`).endsWith(".pdf"));
  assert.equal(riskyAttachment("factura.pdf.exe"), true);
  assert.equal(riskyAttachment("factura.pdf"), false);
});

test("el mensaje archivado conserva la procedencia y no se interpreta como Markdown", () => {
  const markdown = messageMarkdown({
    subject: "Acta | *importante*",
    from: { name: "Ana", address: "ana@uni.edu" },
    to: [{ name: "", address: "beto@uni.edu" }],
    cc: [],
    date: Date.UTC(2026, 10, 20, 9, 30),
    account: "ana@uni.edu",
    messageId: "<abc@uni.edu>",
    text: "Hola\n```\n[[Enlace]] #etiqueta",
    attachments: [{ name: "acta.pdf", size: 2048 }],
    archivedAt: Date.UTC(2026, 10, 21),
  });
  assert.ok(markdown.startsWith("# Acta \\| \\*importante\\*"));
  assert.ok(markdown.includes("| Message-ID | \\<abc@uni.edu\\> |"));
  assert.ok(markdown.includes("````text\nHola\n```\n[[Enlace]] #etiqueta\n````"));
  assert.ok(markdown.includes("- acta.pdf (2 KB)"));
});

test("cursor de la lista y plan de sincronización de una carpeta", () => {
  const cursor = encodeCursor(1700000000000, "abc");
  assert.deepEqual(decodeCursor(cursor), { at: 1700000000000, id: "abc" });
  assert.equal(decodeCursor("basura"), null);
  assert.deepEqual(
    folderPlan({ storedValidity: 5, serverValidity: 6, lastUid: 90, backfillDone: true }),
    {
      reset: true,
      fromUid: 1,
      backfill: true,
    },
  );
  assert.deepEqual(
    folderPlan({ storedValidity: 5, serverValidity: 5, lastUid: 90, backfillDone: true }),
    {
      reset: false,
      fromUid: 91,
      backfill: false,
    },
  );
  assert.deepEqual(vanished([1, 2, 3, 5], [1, 3, 4]), [2, 5]);
});

test("la firma va debajo de un mensaje nuevo y encima del texto citado", () => {
  assert.equal(withSignature("", "Ana\nMSP"), "\n\n-- \nAna\nMSP");
  assert.equal(withSignature("Hola", "Ana"), "Hola\n\n-- \nAna");
  assert.equal(
    withSignature("\n\nEl lunes, Beto escribió:\n> hola", "Ana"),
    "\n\n-- \nAna\n\nEl lunes, Beto escribió:\n> hola",
  );
  assert.equal(withSignature("Hola", "  "), "Hola");
  assert.equal(swapSignature("Hola\n\n-- \nAna", "Ana", "Ana (MSP)"), "Hola\n\n-- \nAna (MSP)");
  assert.equal(swapSignature("Hola", "", "Ana"), "Hola\n\n-- \nAna");
  assert.equal(swapSignature("Hola\n\n-- \nAna", "Ana", ""), "Hola");
});

test("a conversation is named by its first message, whatever order its replies arrive in", () => {
  const first = threadKey({ messageId: "<A@x>" });
  const second = threadKey({ messageId: "<b@x>", inReplyTo: "<a@x>", references: "<a@x>" });
  const third = threadKey({ messageId: "<c@x>", inReplyTo: "<b@x>", references: "<a@x> <b@x>" });
  // A client that kept only In-Reply-To still lands in the conversation of what it answers.
  const loose = threadKey({ messageId: "<d@x>", inReplyTo: "<A@X>" });
  assert.deepEqual([first, second, third, loose], ["<a@x>", "<a@x>", "<a@x>", "<a@x>"]);
  assert.equal(threadKey({}), "");
  const raw = "References: <a@x>\r\n <b@x>\r\nIn-Reply-To: <b@x>\r\n";
  assert.equal(headerValue(raw, "references"), "<a@x> <b@x>");
  assert.equal(headerValue(raw, "in-reply-to"), "<b@x>");
});

test("who a reply brings into a conversation and who it leaves out", () => {
  const person = (address: string) => ({ name: address.split("@")[0]!, address });
  const first = { from: person("ana@x"), to: [person("yo@x")], cc: [person("carla@x")] };
  const reply = { from: person("yo@x"), to: [person("ANA@x")], cc: [person("dani@x")] };
  const changes = recipientChanges(first, reply);
  assert.deepEqual(
    changes.added.map((item) => item.address),
    ["dani@x"],
  );
  assert.deepEqual(
    changes.removed.map((item) => item.address),
    ["carla@x"],
  );
  // Writing back to the sender is not adding anyone.
  assert.deepEqual(
    recipientChanges(first, {
      ...first,
      from: person("yo@x"),
      to: [person("ana@x")],
      cc: [person("carla@x")],
    }),
    {
      added: [],
      removed: [],
    },
  );
});

test("a folder name: one level, not empty, not the inbox, no wildcards or separators", () => {
  assert.equal(folderNameError("Proyectos"), null);
  assert.equal(folderNameError("  Facturas 2026  "), null);
  assert.equal(folderNameError("Clientes.Norte", "/"), null);
  assert.match(folderNameError("   ") ?? "", /Escribe un nombre/);
  assert.match(folderNameError("a".repeat(201)) ?? "", /demasiado largo/);
  assert.match(folderNameError("Padre/Hija") ?? "", /«\/»/);
  assert.match(folderNameError("Clientes.Norte", ".") ?? "", /«\.»/);
  assert.match(folderNameError("Todo*") ?? "", /no permitidos/);
  assert.match(folderNameError("100%") ?? "", /no permitidos/);
  assert.match(folderNameError("a\tb") ?? "", /no permitidos/);
  assert.match(folderNameError("inbox") ?? "", /bandeja de entrada/);
});

test("a renamed IMAP folder takes its subfolders along, and nothing else", () => {
  assert.equal(renamedPath("Clientes", "Clientes", "Cuentas", "/"), "Cuentas");
  assert.equal(renamedPath("Clientes/Norte", "Clientes", "Cuentas", "/"), "Cuentas/Norte");
  assert.equal(
    renamedPath("Clientes/Norte/2026", "Clientes", "Cuentas", "/"),
    "Cuentas/Norte/2026",
  );
  assert.equal(renamedPath("INBOX.a.b", "INBOX.a", "INBOX.c", "."), "INBOX.c.b");
  // A sibling that only starts with the same letters is another folder.
  assert.equal(renamedPath("ClientesViejos", "Clientes", "Cuentas", "/"), null);
  assert.equal(renamedPath("Otros", "Clientes", "Cuentas", "/"), null);
});

test("CONDSTORE: the stored MODSEQ never passes changes nobody read", () => {
  // A slice spent on the initial window: the changes since 100 are read next time.
  assert.deepEqual(modseqStep({ condstore: true, stored: "100", server: "140", timeLeft: false }), {
    scan: false,
    save: null,
  });
  assert.deepEqual(modseqStep({ condstore: true, stored: "100", server: "140", timeLeft: true }), {
    scan: true,
    save: "140",
  });
  assert.deepEqual(modseqStep({ condstore: true, stored: "140", server: "140", timeLeft: true }), {
    scan: false,
    save: null,
  });
  // First visit, a server without CONDSTORE, or no MODSEQ at all.
  assert.deepEqual(modseqStep({ condstore: true, stored: null, server: "7", timeLeft: false }), {
    scan: false,
    save: "7",
  });
  assert.deepEqual(modseqStep({ condstore: false, stored: "1", server: "9", timeLeft: true }), {
    scan: false,
    save: "9",
  });
  assert.deepEqual(modseqStep({ condstore: true, stored: "1", server: null, timeLeft: true }), {
    scan: false,
    save: null,
  });
});

test("an archived message's header: every format shows the same fields", () => {
  const header = messageHeader({
    subject: "  ",
    from: { name: "Ana", address: "ana@prueba.test" },
    to: [{ name: "", address: "beto@prueba.test" }],
    cc: [],
    date: Date.UTC(2026, 11, 11, 9, 30),
    account: "ana@prueba.test",
    messageId: "<x@prueba.test>",
    text: "",
    attachments: [{ name: "plano.pdf", size: 2048 }],
    archivedAt: Date.UTC(2026, 11, 11, 10, 0),
  });
  assert.deepEqual(
    header.map(([label]) => label),
    ["Asunto", "De", "Para", "Fecha", "Cuenta", "Message-ID", "Archivado", "Adjuntos"],
  );
  assert.equal(header[0]![1], "(sin asunto)");
  assert.equal(header[3]![1], "2026-12-11 09:30 UTC");
  assert.equal(header[7]![1], "plano.pdf (2 KB)");
});
