import assert from "node:assert/strict";
import test from "node:test";
import { documentLevel, visibleWorkspace, type OwnLevel } from "../../src/domain/workspace-view.ts";

const given = (folders: string[], docs: Record<string, OwnLevel> = {}) => ({
  folders: Object.fromEntries(folders.map((id) => [id, "read" as const])),
  docs,
});

const portfolios = [
  { id: "root", parentId: null },
  { id: "a", parentId: "root" },
  { id: "b", parentId: "root" },
  { id: "a1", parentId: "a" },
];
const documents = [
  { id: "d-root", portfolioId: "root" },
  { id: "d-a", portfolioId: "a" },
  { id: "d-b", portfolioId: "b" },
  { id: "d-a1", portfolioId: "a1" },
];

test("sin concesión solo se ve el espacio, vacío", () => {
  const view = visibleWorkspace("root", portfolios, documents, given([]));
  assert.deepEqual(
    view.portfolios.map((portfolio) => portfolio.id),
    ["root"],
  );
  assert.deepEqual(view.documents, []);
});

test("una concesión no abre las carpetas de dentro ni las hermanas", () => {
  const view = visibleWorkspace("root", portfolios, documents, given(["a"]));
  assert.deepEqual(
    view.portfolios.map((portfolio) => portfolio.id),
    ["root", "a"],
  );
  assert.deepEqual(
    view.documents.map((document) => document.id),
    ["d-a"],
  );
});

test("para llegar a una carpeta anidada se ven los padres, sin sus documentos", () => {
  const view = visibleWorkspace("root", portfolios, documents, given(["a1"]));
  assert.deepEqual(
    view.portfolios.map((portfolio) => portfolio.id),
    ["root", "a", "a1"],
  );
  assert.deepEqual(
    view.documents.map((document) => document.id),
    ["d-a1"],
  );
});

test("replicar deja cada carpeta concedida con sus documentos", () => {
  const view = visibleWorkspace("root", portfolios, documents, given(["a", "a1"]));
  assert.deepEqual(
    view.documents.map((document) => document.id),
    ["d-a", "d-a1"],
  );
});

const placed = (view: { documents: { id: string; portfolioId: string | null }[] }) =>
  view.documents.map((document) => `${document.id}@${document.portfolioId}`);

test("un documento cerrado a una persona no sale aunque vea su carpeta", () => {
  const view = visibleWorkspace("root", portfolios, documents, given(["a"], { "d-a": "none" }));
  assert.deepEqual(placed(view), []);
  assert.deepEqual(
    view.portfolios.map((portfolio) => portfolio.id),
    ["root", "a"],
  );
});

test("un documento suelto cuelga de lo más cercano que ve, sin enseñar su carpeta", () => {
  const alone = visibleWorkspace("root", portfolios, documents, given([], { "d-a1": "read" }));
  assert.deepEqual(placed(alone), ["d-a1@root"]);
  assert.deepEqual(
    alone.portfolios.map((portfolio) => portfolio.id),
    ["root"],
  );
  const near = visibleWorkspace("root", portfolios, documents, given(["a"], { "d-a1": "read" }));
  assert.deepEqual(placed(near), ["d-a@a", "d-a1@a"]);
});

test("el permiso del documento manda sobre el de su carpeta, en los dos sentidos", () => {
  const grants = {
    folders: { a: "read" as const },
    docs: { x: "edit" as const, y: "none" as const },
  };
  assert.equal(documentLevel(grants, { id: "x", portfolioId: "a" }), "edit");
  assert.equal(documentLevel(grants, { id: "y", portfolioId: "a" }), null);
  assert.equal(documentLevel(grants, { id: "z", portfolioId: "a" }), "read");
  assert.equal(documentLevel(grants, { id: "constructor", portfolioId: "toString" }), null);
});
