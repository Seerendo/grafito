import assert from "node:assert/strict";
import { test } from "node:test";
import { inBlock, parseMessage, plainOf, type Node } from "../../src/domain/chat-format.ts";

/** Short, to compare: bold(a italic(b)). */
const shown = (nodes: readonly Node[]): string =>
  nodes
    .map((node) =>
      "inside" in node
        ? `${node.type}(${shown(node.inside)})`
        : node.type === "text"
          ? node.text
          : node.type === "block"
            ? `block[${node.language}](${node.text})`
            : `${node.type}(${node.text})`,
    )
    .join("");
const parsed = (text: string) => shown(parseMessage(text));

test("negrita, itálica, subrayado, tachado y código", () => {
  assert.equal(
    parsed("**a** *b* _c_ __d__ ~~e~~ `f`"),
    "bold(a) italic(b) italic(c) underline(d) strike(e) code(f)",
  );
  assert.equal(parsed("***a***"), "bold(italic(a))");
  assert.equal(parsed("*a **b** c*"), "italic(a bold(b) c)");
  assert.equal(parsed("**a _b_**, y"), "bold(a italic(b)), y");
  assert.equal(parsed("¡**dos palabras**!"), "¡bold(dos palabras)!");
});

test("lo que no cierra o está dentro de una palabra se queda como está", () => {
  for (const text of [
    "un_nombre_largo y otro_nombre",
    "2 * 3 * 4 = 24",
    "2*3*4",
    "**sin cerrar",
    "* una lista\n* con otra",
    "**",
    "****",
    "``",
    "~~~",
    "a > b",
    "``` ```",
    "correo@ejemplo.com",
  ])
    assert.equal(parsed(text), text);
  assert.equal(parsed("`**no** _es_`"), "code(**no** _es_)");
});

test("un enlace no pierde sus signos", () => {
  assert.equal(
    parsed("mira https://a.test/un_dos_tres y _esto_."),
    "mira link(https://a.test/un_dos_tres) y italic(esto).",
  );
  assert.equal(parsed("**https://a.test/x**"), "bold(link(https://a.test/x))");
  assert.equal(parsed("javascript:alert(1)"), "javascript:alert(1)");
});

test("bloques de código y citas", () => {
  assert.equal(
    parsed("Mira:\n```ts\nconst a = **1**;\n\n  b_c_d\n```\n¿ves?"),
    "Mira:block[ts](const a = **1**;\n\n  b_c_d)¿ves?",
  );
  assert.equal(parsed("```una línea```"), "block[](una línea)");
  assert.equal(parsed("```\n  sangrado\n```"), "block[](  sangrado)");
  assert.equal(parsed("```js\nsin cerrar"), "```js\nsin cerrar");
  assert.equal(parsed("> uno\n> **dos**\ntres"), "quote(uno\nbold(dos))tres");
  assert.equal(inBlock("```js\nx", 7), true);
  assert.equal(inBlock("```js\nx\n``` y", 13), false);
});

test("una mención es de quien se eligió, no de quien se llame parecido", () => {
  const mentions = [
    { id: "1", name: "Ana" },
    { id: "2", name: "Ana María" },
  ];
  assert.deepEqual(parseMessage("@Ana María y **@Ana**, no @Anabel ni x@Ana", mentions), [
    { type: "mention", id: "2", text: "@Ana María" },
    { type: "text", text: " y " },
    { type: "bold", inside: [{ type: "mention", id: "1", text: "@Ana" }] },
    { type: "text", text: ", no @Anabel ni x@Ana" },
  ]);
});

test("en una línea se dice sin los signos", () => {
  assert.equal(plainOf("**Hola**, `x` > y"), "Hola, x > y");
  assert.equal(plainOf("```js\nlet a\n```"), "let a");
});

test("un mensaje hecho para tardar no tarda", () => {
  const start = performance.now();
  for (const piece of ["_a ", "**a ", "*", "`", "```", "@A ", "> ", "*a **b ", "https://", "~~_*"])
    parseMessage(piece.repeat(Math.floor(8000 / piece.length)), [{ id: "1", name: "Ab" }]);
  assert.ok(performance.now() - start < 1500, `${performance.now() - start} ms`);
});
