import assert from "node:assert/strict";
import { test } from "node:test";
import { accessWord, kindWord, visibilityWord, yesNo } from "../../../src/server/mcp/tools/args.ts";
import { translate } from "../../../src/domain/i18n.ts";

/** What agents write in the arguments of the column tools. */

test("sí and no as an agent writes them", () => {
  for (const value of [true, 1, "sí", "Si", "true", "yes", "varios"])
    assert.equal(yesNo(value), true);
  for (const value of [false, 0, "no", "False", "uno"]) assert.equal(yesNo(value), false);
  for (const value of ["", "quizá", null, undefined, {}]) assert.equal(yesNo(value), undefined);
});

test("what the column tools say, in English", () => {
  assert.equal(
    translate("en", "Añadió la columna «Estado» a «Tareas»"),
    "Added the column “Estado” to “Tareas”",
  );
  assert.equal(
    translate("en", "«color» no es un tipo de columna."),
    "“color” is not a column type.",
  );
  assert.equal(
    translate(
      "en",
      "Para borrar «Estado» y sus valores, pregunta a la persona y, cuando confirme, repite su nombre en confirm.",
    ),
    "To delete “Estado” and its values, ask the person and, once they confirm, repeat its name in confirm.",
  );
});

test("permissions, visibility and kind as an agent writes them", () => {
  assert.equal(accessWord("Solo lectura"), "read");
  assert.equal(accessWord("edición"), "edit");
  assert.equal(accessWord("Editar"), "edit");
  assert.equal(accessWord("administrador"), "admin");
  assert.equal(accessWord("quitar"), "none");
  assert.equal(accessWord("sin acceso"), "none");
  assert.equal(accessWord("dueño"), undefined);
  assert.equal(visibilityWord("Pública"), "public");
  assert.equal(visibilityWord("privado"), "private");
  assert.equal(visibilityWord("compartida"), undefined);
  assert.equal(kindWord("carpeta"), "portfolio");
  assert.equal(kindWord("archivo"), "document");
  assert.equal(kindWord(""), null);
  assert.equal(kindWord("imagen"), undefined);
});

test("what the sharing tools say, in English", () => {
  assert.equal(
    translate("en", "Dio a Ana el permiso edit en «Plan»"),
    "Gave Ana the edit permission on “Plan”",
  );
  assert.equal(translate("en", "Hizo público «Obra norte»"), "Made “Obra norte” public");
  assert.equal(
    translate("en", "No puedes dar más de lo que se compartió con la organización."),
    "You cannot give more than what was shared with the organization.",
  );
});
