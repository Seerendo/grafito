import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { adoptInstallSecrets, installSecrets } from "../../src/server/install-secrets.ts";

/** Installation-specific secrets replace publicly known example values. */

const dir = () => mkdtempSync(join(tmpdir(), "grafito-secrets-"));

test("los valores de ejemplo publicados se sustituyen; la clave vieja pasa a ser la anterior", () => {
  const folder = dir();
  const env: Record<string, string | undefined> = {
    BETTER_AUTH_SECRET: "grafito-dev-secret-cambia-esto",
    GRAFITO_ENCRYPTION_KEY: "grafito-dev-encryption-key-cambia-esto-0001",
  };
  assert.deepEqual(installSecrets(env, folder), ["BETTER_AUTH_SECRET", "GRAFITO_ENCRYPTION_KEY"]);
  assert.notEqual(env.BETTER_AUTH_SECRET, "grafito-dev-secret-cambia-esto");
  assert.ok(env.BETTER_AUTH_SECRET!.length >= 32);
  assert.equal(env.GRAFITO_ENCRYPTION_KEY_PREVIOUS, "grafito-dev-encryption-key-cambia-esto-0001");
  assert.equal(
    readFileSync(join(folder, "BETTER_AUTH_SECRET"), "utf8").trim(),
    env.BETTER_AUTH_SECRET,
  );
  rmSync(folder, { recursive: true });
});

test("sin valor se crea uno, y el mismo en el siguiente arranque", () => {
  const folder = dir();
  const first: Record<string, string | undefined> = {};
  installSecrets(first, folder);
  const second: Record<string, string | undefined> = {};
  installSecrets(second, folder);
  assert.equal(second.BETTER_AUTH_SECRET, first.BETTER_AUTH_SECRET);
  assert.equal(second.GRAFITO_ENCRYPTION_KEY, first.GRAFITO_ENCRYPTION_KEY);
  // Older versions encrypted with the example key; existing ciphertext must remain readable.
  assert.equal(
    first.GRAFITO_ENCRYPTION_KEY_PREVIOUS,
    "grafito-dev-encryption-key-cambia-esto-0001",
  );
  rmSync(folder, { recursive: true });
});

test("un secreto propio no se toca", () => {
  const folder = dir();
  const env: Record<string, string | undefined> = {
    BETTER_AUTH_SECRET: "un-secreto-propio-largo-de-verdad-0123456789",
    GRAFITO_ENCRYPTION_KEY: "otra-clave-propia-larga-de-verdad-0123456789",
  };
  assert.deepEqual(installSecrets(env, folder), []);
  assert.equal(env.BETTER_AUTH_SECRET, "un-secreto-propio-largo-de-verdad-0123456789");
  rmSync(folder, { recursive: true });
});

test("al actualizar sin clave en .env, lo cifrado con la de ejemplo se sigue leyendo", async () => {
  const { encrypt, open } = await import("../../src/server/crypto.ts");
  const folder = dir();
  const saved = { ...process.env };
  try {
    process.env.GRAFITO_ENCRYPTION_KEY = "grafito-dev-encryption-key-cambia-esto-0001";
    const sealed = encrypt("clave-de-ia");
    delete process.env.GRAFITO_ENCRYPTION_KEY;
    delete process.env.GRAFITO_ENCRYPTION_KEY_PREVIOUS;
    installSecrets(process.env, folder);
    assert.deepEqual(open(sealed), { value: "clave-de-ia", stale: true });
    assert.equal(open(encrypt("nueva")).stale, false);
  } finally {
    for (const key of [
      "BETTER_AUTH_SECRET",
      "GRAFITO_ENCRYPTION_KEY",
      "GRAFITO_ENCRYPTION_KEY_PREVIOUS",
    ]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(folder, { recursive: true });
  }
});

test("mail-sync espera, sin fallar, a los secretos que todavía no puede leer", () => {
  const folder = dir();
  try {
    // A path it cannot read as a file: in Docker, a root-owned secret the app has not handed to
    // `node` yet fails the same way (the read throws).
    mkdirSync(join(folder, "BETTER_AUTH_SECRET"));
    mkdirSync(join(folder, "GRAFITO_ENCRYPTION_KEY"));
    assert.equal(adoptInstallSecrets({}, folder), false);
    rmSync(join(folder, "BETTER_AUTH_SECRET"), { recursive: true });
    rmSync(join(folder, "GRAFITO_ENCRYPTION_KEY"), { recursive: true });
    const created: Record<string, string | undefined> = {};
    installSecrets(created, folder);
    const adopted: Record<string, string | undefined> = {};
    assert.equal(adoptInstallSecrets(adopted, folder), true);
    assert.equal(adopted.BETTER_AUTH_SECRET, created.BETTER_AUTH_SECRET);
    assert.equal(adopted.GRAFITO_ENCRYPTION_KEY, created.GRAFITO_ENCRYPTION_KEY);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("varias instancias que arrancan a la vez acaban con la misma clave", async () => {
  const module = new URL("../../src/server/install-secrets.ts", import.meta.url).href;
  const code = `const { installSecrets } = await import(${JSON.stringify(module)});
    while (Date.now() < Number(process.argv[2])) {}
    const env = {}; console.warn = () => {}; installSecrets(env, process.argv[1]);
    process.stdout.write(env.GRAFITO_ENCRYPTION_KEY ?? "none");`;
  for (let round = 0; round < 4; round += 1) {
    const folder = dir();
    try {
      const at = String(Date.now() + 1000);
      const keys = await Promise.all(
        Array.from(
          { length: 5 },
          () =>
            new Promise<string>((resolve, reject) => {
              const child = spawn(process.execPath, [
                "--input-type=module",
                "-e",
                code,
                folder,
                at,
              ]);
              let out = "";
              child.stdout.on("data", (chunk) => (out += String(chunk)));
              child.on("error", reject);
              child.on("close", () => resolve(out));
            }),
        ),
      );
      assert.equal(new Set(keys).size, 1, keys.join(" "));
      assert.ok(keys[0]!.length >= 32);
      // No drafts left behind.
      assert.deepEqual(readdirSync(folder).sort(), [
        "BETTER_AUTH_SECRET",
        "GRAFITO_ENCRYPTION_KEY",
      ]);
    } finally {
      rmSync(folder, { recursive: true });
    }
  }
});

test("sin dónde guardar la clave no se usa una temporal: no hay cifrado", () => {
  const folder = dir();
  try {
    writeFileSync(join(folder, "archivo"), "x");
    const env: Record<string, string | undefined> = {
      GRAFITO_ENCRYPTION_KEY: "grafito-dev-encryption-key-cambia-esto-0001",
    };
    installSecrets(env, join(folder, "archivo"));
    assert.equal(env.GRAFITO_ENCRYPTION_KEY, undefined);
    assert.ok(env.BETTER_AUTH_SECRET!.length >= 32);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("una clave guardada pero incompleta no se sustituye", () => {
  const folder = dir();
  try {
    writeFileSync(join(folder, "GRAFITO_ENCRYPTION_KEY"), "corta");
    const env: Record<string, string | undefined> = {};
    installSecrets(env, folder);
    assert.equal(env.GRAFITO_ENCRYPTION_KEY, undefined);
    assert.equal(readFileSync(join(folder, "GRAFITO_ENCRYPTION_KEY"), "utf8"), "corta");
  } finally {
    rmSync(folder, { recursive: true });
  }
});
