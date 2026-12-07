import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { NO_RULES, parseRules } from "../../../src/domain/file-extensions.ts";
import { BatchProgress, planBatch } from "../../../src/domain/vault/upload-batch.ts";
import {
  fitName,
  MAX_FILE_NAME,
  MAX_FOLDER_NAME,
  MAX_UPLOAD_PATH,
  TITLE_ROOM,
  uploadFileName,
  uploadFolderName,
  uploadPathProblem,
  uploadTitleBase,
} from "../../../src/domain/vault/upload-names.ts";

/** Uploads whose paths or names are longer than the server stores. */

// The same checks the server applies to each folder and file of an upload (importFolder,
// /api/files/uploads, uploads.complete, createSharedPortfolio, addSharedFile).
const folderName = z.string().trim().min(1).max(MAX_FOLDER_NAME);
const fileName = z.string().trim().min(1).max(MAX_FILE_NAME);

const longFolder = (index: number) => `carpeta-${index}-${"subcarpeta muy larga ".repeat(8)}`;
const longFile = `${"informe trimestral de la obra ".repeat(9)}final.pdf`;
const deepPath = [0, 1, 2, 3, 4, 5].map(longFolder).join("/") + `/${longFile}`;

test("un nombre que cabe no cambia", () => {
  assert.equal(fitName("informe.pdf", MAX_FILE_NAME), "informe.pdf");
  assert.equal(uploadFolderName("Obra"), "Obra");
  const exact = "a".repeat(MAX_FILE_NAME - 4) + ".pdf";
  assert.equal(uploadFileName(exact), exact);
});

test("un nombre de archivo largo se acorta conservando el inicio y la extensión", () => {
  assert.ok(longFile.length > MAX_FILE_NAME);
  const fitted = uploadFileName(longFile);
  assert.ok(fitted.length <= MAX_FILE_NAME, `${fitted.length}`);
  assert.ok(fitted.endsWith(".pdf"));
  assert.ok(fitted.startsWith("informe trimestral de la obra"));
  assert.ok(fitted.includes("…"));
  assert.equal(uploadFileName(longFile), fitted, "the same name always fits the same way");
});

test("dos nombres largos que empiezan igual no se confunden", () => {
  const a = `${"x".repeat(300)}-a.txt`;
  const b = `${"x".repeat(300)}-b.txt`;
  assert.notEqual(uploadFileName(a), uploadFileName(b));
  assert.notEqual(uploadFolderName(a), uploadFolderName(b));
});

test("una carpeta larga se acorta sin tratar su punto como extensión", () => {
  const name = `${"proyecto ".repeat(20)}v2.final`;
  const fitted = uploadFolderName(name);
  assert.ok(fitted.length <= MAX_FOLDER_NAME);
  assert.ok(!fitted.endsWith(".final"));
});

test("no parte caracteres de dos unidades (emoji)", () => {
  const fitted = fitName(`${"😀".repeat(150)}.png`, MAX_FILE_NAME);
  assert.ok(fitted.length <= MAX_FILE_NAME);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(fitted), "no lone high surrogate");
  assert.ok(!/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(fitted), "no lone low surrogate");
});

test("el título deja sitio para el número que lo hace único", () => {
  const base = uploadTitleBase("t".repeat(500));
  assert.ok(base.length <= MAX_FILE_NAME - TITLE_ROOM);
  assert.ok(fileName.safeParse(`${base} 1234`).success);
});

test("una ruta de más de 300 caracteres se planifica con nombres que el servidor acepta", () => {
  assert.ok(deepPath.length > 300, `${deepPath.length}`);
  const entries = planBatch([{ relativePath: deepPath, size: 7 }], [], NO_RULES);
  const folders = entries.filter((entry) => entry.kind === "folder");
  const files = entries.filter((entry) => entry.kind === "file");
  assert.equal(folders.length, 6);
  assert.equal(files.length, 1);
  // Paths stay whole: they place each entry in its folder.
  assert.equal(files[0]?.path, deepPath);
  assert.equal(files[0]?.folder, folders[5]?.path);
  assert.equal(files[0]?.state, "pending");
  for (const folder of folders) assert.ok(folderName.safeParse(folder.name).success, folder.name);
  assert.ok(fileName.safeParse(files[0]?.name).success);
  assert.ok(files[0]?.name.endsWith(".pdf"));
});

test("las extensiones bloqueadas se juzgan por el nombre completo", () => {
  const entries = planBatch(
    [{ relativePath: `${"a".repeat(400)}.exe`, size: 1 }],
    [],
    parseRules("exe", ""),
  );
  assert.equal(entries[0]?.state, "skipped");
  assert.ok(entries[0]?.name.endsWith(".exe"));
});

test("un archivo que no se pudo leer falla solo, con su motivo, y el resto sigue", () => {
  const entries = planBatch([{ relativePath: "Obra/a.pdf", size: 3 }], [], NO_RULES, [
    { path: `Obra/${longFolder(1)}/${longFile}`, kind: "file" },
  ]);
  const batch = new BatchProgress(entries);
  assert.equal(batch.counts.files.pending, 1);
  assert.equal(batch.counts.files.failed, 1);
  assert.equal(batch.problems.length, 1);
  assert.match(batch.problems[0]!.reason, /^No se pudo leer «informe trimestral/);
  assert.match(batch.problems[0]!.reason, /ruta sea demasiado larga/);
  assert.ok(batch.problems[0]!.reason.length < 300, "the message names the file briefly");
});

test("pasado el límite absoluto, la entrada se rechaza con un mensaje y no rompe la carga", () => {
  const huge = `${"nivel/".repeat(Math.ceil(MAX_UPLOAD_PATH / 6))}fin.txt`;
  assert.ok(uploadPathProblem(huge));
  assert.equal(uploadPathProblem(deepPath), null);
  const entries = planBatch(
    [
      { relativePath: huge, size: 1 },
      { relativePath: "ok.txt", size: 2 },
    ],
    [],
    NO_RULES,
  );
  assert.deepEqual(
    entries.map((entry) => [entry.kind, entry.state]),
    [
      ["file", "pending"],
      ["file", "failed"],
    ],
  );
  assert.match(entries[1]!.reason, /^La ruta de «fin\.txt» es demasiado larga/);
});

test("dos nombres largos con la misma marca corta antigua siguen distintos", () => {
  const p = "x".repeat(200);
  assert.notEqual(uploadFileName(`${p}-1969.txt`), uploadFileName(`${p}-22287.txt`));
});

test("una carpeta vacía con ruta demasiado larga se informa, no se pierde", () => {
  const huge = "nivel/".repeat(Math.ceil(MAX_UPLOAD_PATH / 6));
  const entries = planBatch([], [huge], NO_RULES);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.state, "failed");
  assert.equal(new BatchProgress(entries).problems.length, 1);
});
