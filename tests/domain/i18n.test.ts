import assert from "node:assert/strict";
import { test } from "node:test";
import { translate } from "../../src/domain/i18n.ts";

/** Interface translation: direct keys, variables and server message patterns. */

test("español: el texto tal cual, con sus variables", () => {
  assert.equal(translate("es", "Guardar"), "Guardar");
  assert.equal(translate("es", "Editar {0}", { 0: "Atlas" }), "Editar Atlas");
});

test("inglés: clave directa y variables", () => {
  assert.equal(translate("en", "Guardar"), "Save");
  assert.equal(translate("en", "Compartir «{0}»", { 0: "Atlas" }), "Share «Atlas»");
});

test("inglés: un mensaje ya armado del servidor se reconoce como patrón", () => {
  assert.equal(
    translate("en", "Conecta Ollama en tu cuenta (Cuenta → IA)."),
    "Connect Ollama in your account (Account → AI).",
  );
  assert.equal(
    translate("en", "«plano.pdf» supera el límite de 100 MB."),
    "«plano.pdf» exceeds the 100 MB limit.",
  );
  assert.equal(translate("en", "Elimina a Lectora"), "Deletes Lectora");
});

test("sin traducción: se queda en español", () => {
  assert.equal(translate("en", "Texto que nadie tradujo"), "Texto que nadie tradujo");
  assert.equal(translate("en", ""), "");
});

test("inglés: carpetas de correo, en la pantalla y por MCP", () => {
  assert.equal(
    translate("en", "Carpeta «{0}» creada.", { 0: "Proyectos" }),
    "Folder “Proyectos” created.",
  );
  assert.equal(translate("en", "El nombre no puede llevar «/»."), "The name cannot contain “/”.");
  assert.equal(
    translate("en", "Creó la carpeta de correo «Facturas»"),
    "Created the email folder “Facturas”",
  );
  assert.equal(translate("en", "No creó la carpeta"), "Did not create the folder");
});

test("inglés: lo que registra el servidor sale entero en inglés, sin mezclar", () => {
  const said = (text: string) => translate("en", text);
  assert.equal(said("Quita el segundo factor de ana"), "Removes the second factor of ana");
  assert.equal(
    said("El portafolio «Obra» está lleno: 1 GB de 1 GB."),
    "The portfolio «Obra» is full: 1 GB of 1 GB.",
  );
  assert.equal(
    said("Clasificación de la carpeta obra: de sin clasificar a Interno."),
    "Classification of the folder obra: from unclassified to Interno.",
  );
  assert.equal(said("Videollamada de Ana"), "Video call of Ana");
  // A pattern that is only a «de» says nothing: what is not known stays as it is.
  for (const text of [
    "Texto de prueba de alguien",
    "De vez en cuando",
    "el gato gris",
    "Por favor",
  ])
    assert.equal(said(text), text);
  assert.equal(translate("en", "{0} de {1}", { 0: 1, 1: 3 }), "1 of 3");
});
