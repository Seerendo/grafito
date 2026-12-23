import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/**
 * Installation secrets sign sessions/file/WOPI tokens and encrypt AI/SMTP credentials. Replace
 * missing or publicly known example values with random secrets in GRAFITO_SECRETS_DIR, separate
 * from database backups. Preserve the legacy encryption key as PREVIOUS when needed so old
 * ciphertext can be read and re-encrypted.
 */

/** Public example values must never be accepted as secrets. */
const PUBLIC_DEFAULTS: Record<string, string[]> = {
  BETTER_AUTH_SECRET: ["grafito-dev-secret-cambia-esto"],
  GRAFITO_ENCRYPTION_KEY: ["grafito-dev-encryption-key-cambia-esto-0001"],
};

let done = false;

export function secretsDir(): string {
  return process.env.GRAFITO_SECRETS_DIR?.trim() || join(process.cwd(), ".data", "secrets");
}

/**
 * The stored secret. A file that is there but unusable is an error, never a reason to write
 * another one: what was sealed with it would be lost.
 */
function readStored(file: string): string {
  // Another instance may be writing it right now where hard links are not available.
  for (let tries = 0; ; tries += 1) {
    const stored = readFileSync(file, "utf8").trim();
    if (stored.length >= 32) return stored;
    if (tries === 20) throw new Error(`${file} está vacío o incompleto.`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}

/** Several instances may start at once: the first to place the file wins and the rest read it. */
export function readOrCreate(
  dir: string,
  name: string,
  write: (random: string) => string = (random) => random,
): string {
  const file = join(dir, name);
  if (existsSync(file)) return readStored(file);
  mkdirSync(dir, { recursive: true });
  const content = `${write(randomBytes(48).toString("base64url"))}\n`;
  const draft = `${file}.${randomBytes(6).toString("hex")}`;
  writeFileSync(draft, content, { mode: 0o600, flag: "wx" });
  try {
    chmodSync(draft, 0o600);
  } catch {
    /* Platforms without POSIX permissions. */
  }
  try {
    linkSync(draft, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      // No hard links on this file system: an exclusive create also lets only one win.
      try {
        writeFileSync(file, content, { mode: 0o600, flag: "wx" });
      } catch (second) {
        if ((second as NodeJS.ErrnoException).code !== "EEXIST") throw second;
      }
    }
  } finally {
    rmSync(draft, { force: true });
  }
  return readStored(file);
}

/** Initialize missing/example environment secrets once per process. */
export function ensureInstallSecrets(): void {
  if (done) return;
  done = true;
  installSecrets(process.env, secretsDir());
}

/**
 * For a second process (the mail-sync worker): take the secrets the app created, never create
 * them, so two processes starting at once cannot end up with different keys. False while the
 * encryption key is not there yet.
 */
export function adoptInstallSecrets(
  env: Record<string, string | undefined> = process.env,
  dir = secretsDir(),
): boolean {
  for (const name of Object.keys(PUBLIC_DEFAULTS)) {
    const current = env[name]?.trim() ?? "";
    if (current && !PUBLIC_DEFAULTS[name]!.includes(current)) continue;
    const file = join(dir, name);
    if (!existsSync(file)) return false;
    let stored: string;
    try {
      stored = readFileSync(file, "utf8").trim();
    } catch {
      // Not readable yet: in Docker the app's entrypoint is still handing older root-owned files
      // to the `node` user (docker/app-entrypoint.sh). Wait as if they were not there.
      return false;
    }
    if (stored.length < 32) return false;
    if (name === "GRAFITO_ENCRYPTION_KEY" && !env.GRAFITO_ENCRYPTION_KEY_PREVIOUS?.trim())
      env.GRAFITO_ENCRYPTION_KEY_PREVIOUS = PUBLIC_DEFAULTS[name]![0];
    env[name] = stored;
  }
  return true;
}

/** Apply secret initialization to an explicit environment and folder; report changes. */
export function installSecrets(env: Record<string, string | undefined>, dir: string): string[] {
  const changed: string[] = [];
  for (const name of Object.keys(PUBLIC_DEFAULTS)) {
    const current = env[name]?.trim() ?? "";
    const isPublic = PUBLIC_DEFAULTS[name]!.includes(current);
    if (current && !isPublic) continue;
    let value: string;
    try {
      value = readOrCreate(dir, name);
    } catch (error) {
      console.error(`[grafito] No se pudo leer o guardar ${name} en ${dir}:`, error);
      if (name === "GRAFITO_ENCRYPTION_KEY") {
        // What a key of this process alone sealed could not be opened after a restart: without a
        // lasting key, Grafito runs but stores no credentials (crypto.ts, EncryptionUnavailable).
        delete env[name];
        continue;
      }
      // Sessions can do with a per-process secret: a restart only signs people in again.
      value = randomBytes(48).toString("base64url");
    }
    // Legacy Compose deployments may have encrypted with the example key; preserve read compatibility.
    if (name === "GRAFITO_ENCRYPTION_KEY" && !env.GRAFITO_ENCRYPTION_KEY_PREVIOUS?.trim()) {
      env.GRAFITO_ENCRYPTION_KEY_PREVIOUS = PUBLIC_DEFAULTS[name]![0];
    }
    env[name] = value;
    changed.push(name);
    console.warn(
      `[grafito] ${name} ${isPublic ? "tenía el valor de ejemplo público" : "no está definido"}: ` +
        `se usa uno propio de esta instalación (${join(dir, name)}).`,
    );
  }
  return changed;
}
