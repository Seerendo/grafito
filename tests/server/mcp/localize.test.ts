import assert from "node:assert/strict";
import { test } from "node:test";
import { localizeResult, localizeSpec, mcpLocale } from "../../../src/server/mcp/localize.ts";
import { INSTRUCTIONS } from "../../../src/server/mcp/protocol.ts";
import { translate } from "../../../src/domain/i18n.ts";
import { MARKDOWN_GUIDE } from "../../../src/domain/vault/markdown-guide.ts";

/** The MCP server speaks the token owner's language; their content stays as written. */

test("the language: the person's preference, else the client's, else Spanish", () => {
  assert.equal(mcpLocale("en", "es-EC,es;q=0.9"), "en");
  assert.equal(mcpLocale("", "en-US,en;q=0.9"), "en");
  assert.equal(mcpLocale("", "fr-FR"), "es");
  assert.equal(mcpLocale("", null), "es");
});

test("tool and parameter descriptions in English", () => {
  const spec = localizeSpec(
    {
      name: "note_outline",
      description:
        "Secciones de una nota Markdown: cada encabezado con su nivel, su ancla (para enlazar con #ancla) y dónde empieza (offset) y cuánto ocupa (length). Úsala antes de leer un documento largo: read_note con ese offset lee solo esa sección, y update_note_section cambia solo una.",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "Id de la nota, o su título" } },
        required: ["id"],
      },
    },
    "en",
  );
  assert.match(spec.description, /^Sections of a Markdown note/);
  assert.equal(spec.parameters.properties.id?.description, "Id of the note, or its title");
  assert.match(translate("en", INSTRUCTIONS), /^Grafito: notes, files/);
  assert.match(translate("en", MARKDOWN_GUIDE), /^Grafito's Markdown/);
});

test("results: Grafito's words translated, the person's content untouched", () => {
  const result = localizeResult(
    {
      error: "No hay una sección con ese título o ancla. Estas son las que hay:",
      sections: [{ title: "Instalación", anchor: "instalación" }],
      content: "No encontré «x» en el PDF.",
      note: "No encontré «x» en el PDF.",
    },
    "en",
  );
  assert.deepEqual(result, {
    error: "No section has that title or anchor. These are the ones there are:",
    sections: [{ title: "Instalación", anchor: "instalación" }],
    content: "No encontré «x» en el PDF.",
    note: "I did not find “x” in the PDF.",
  });
  // Spanish is the source: nothing changes.
  const same = { error: "Ya no está." };
  assert.equal(localizeResult(same, "es"), same);
});
