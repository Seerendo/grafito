import type { Sql } from "@/lib/db";
import { PROVIDER_SECRETS } from "../lib/auth/provider-secrets.ts";
import {
  encrypt,
  encryptionReady,
  isSealed,
  keyId,
  open,
  retirePublicPrevious,
  setKeyMismatch,
} from "./crypto.ts";

/**
 * At start: check that the encryption key is the one this database was sealed with, then
 * re-encrypt every stored secret that still opens only with the previous key, and stop accepting
 * the public example as previous key (security finding GRAF-05). Any new column holding
 * encrypt() output must be added to STORES: what is not listed there is lost when the
 * administrator removes GRAFITO_ENCRYPTION_KEY_PREVIOUS.
 */

export type RotationReport = {
  key: "ok" | "mismatch" | "missing";
  resealed: number;
  /** Open with neither key; the screen that uses each one asks for it again. */
  unreadable: number;
};

type Entry = {
  value: string;
  /** Replace the stored value only if nobody changed it meanwhile (an OAuth token refresh). */
  save: (next: string, previous: string) => Promise<unknown>;
  /** Values written before this column was sealed are plain text. */
  plain?: boolean;
};

type Store = (sql: Sql) => Promise<Entry[]>;

const gitTokens: Store = async (sql) => {
  const rows = await sql<{ id: string; token: string }>`select id, token from git_link`;
  return rows.map((row) => ({
    value: row.token,
    save: (next, previous) =>
      sql`update git_link set token = ${next} where id = ${row.id} and token = ${previous}`,
  }));
};

const smtpPassword: Store = async (sql) => {
  const rows = await sql<{ value: string }>`
    select value from app_setting where key = 'mail_password'
  `;
  return rows.map((row) => ({
    value: row.value,
    save: (next, previous) =>
      sql`update app_setting set value = ${next} where key = 'mail_password' and value = ${previous}`,
  }));
};

const mailAccounts: Store = async (sql) => {
  const rows = await sql<{ id: string; secret: string }>`
    select id, secret from mail_account where secret <> ''
  `;
  return rows.map((row) => ({
    value: row.secret,
    save: (next, previous) =>
      sql`update mail_account set secret = ${next} where id = ${row.id} and secret = ${previous}`,
  }));
};

const signInProviders: Store = async (sql) => {
  const rows = await sql<{ id: string; config: string }>`select id, config from auth_provider`;
  const entries: Entry[] = [];
  for (const row of rows) {
    let config: Record<string, unknown>;
    try {
      config = JSON.parse(row.config) as Record<string, unknown>;
    } catch {
      continue;
    }
    for (const key of PROVIDER_SECRETS) {
      const value = config[key];
      if (typeof value !== "string" || !value) continue;
      entries.push({
        value,
        plain: !isSealed(value),
        save: (next) =>
          sql`
            update auth_provider set config = jsonb_set(config::jsonb, ${`{${key}}`}::text[], to_jsonb(${next}::text))::text
            where id = ${row.id} and config::jsonb ->> ${key}::text = ${value}
          `,
      });
    }
  }
  return entries;
};

const workHooks: Store = async (sql) => {
  const rows = await sql<{ id: string; secret: string }>`select id, secret from work_hook`;
  return rows.map((row) => ({
    value: row.secret,
    save: (next, previous) =>
      sql`update work_hook set secret = ${next} where id = ${row.id} and secret = ${previous}`,
  }));
};

const workRepos: Store = async (sql) => {
  const rows = await sql<{ id: string; secret: string; signing: string }>`
    select id, secret, signing from work_repo
  `;
  return rows.flatMap((row) => [
    {
      value: row.secret,
      save: (next: string, previous: string) =>
        sql`update work_repo set secret = ${next} where id = ${row.id} and secret = ${previous}`,
    },
    ...(row.signing
      ? [
          {
            value: row.signing,
            save: (next: string, previous: string) =>
              sql`update work_repo set signing = ${next} where id = ${row.id} and signing = ${previous}`,
          },
        ]
      : []),
  ]);
};

/** Each patient has a key: what it seals stays as it is. */
const clinicKeys: Store = async (sql) => {
  const [secrets, patients] = await Promise.all([
    sql<{ id: string; secret: string }>`select id, secret from clinic_secret`,
    sql<{ id: string; key: string }>`select id, key from clinic_patient`,
  ]);
  return [
    ...secrets.map((row) => ({
      value: row.secret,
      save: (next: string, previous: string) =>
        sql`update clinic_secret set secret = ${next} where id = ${row.id} and secret = ${previous}`,
    })),
    ...patients.map((row) => ({
      value: row.key,
      save: (next: string, previous: string) =>
        sql`update clinic_patient set key = ${next} where id = ${row.id} and key = ${previous}`,
    })),
  ];
};

const STORES: Store[] = [
  gitTokens,
  smtpPassword,
  mailAccounts,
  signInProviders,
  workHooks,
  workRepos,
  clinicKeys,
];

const KEY_ID = "encryption_key_id";

/**
 * Compare the key with the one recorded for this database. A different key that is not the
 * previous one means the secrets volume was lost or replaced: sealing with it would mix two keys,
 * so it is refused until the right key is back (docs/OPERATIONS.md).
 */
async function checkKey(sql: Sql): Promise<"ok" | "rotated" | "mismatch"> {
  const current = keyId(process.env.GRAFITO_ENCRYPTION_KEY)!;
  await sql`
    insert into app_setting (key, value) values (${KEY_ID}, ${current}) on conflict (key) do nothing
  `;
  const rows = await sql<{ value: string }>`select value from app_setting where key = ${KEY_ID}`;
  const recorded = rows[0]?.value;
  if (recorded === current) return "ok";
  return recorded === keyId(process.env.GRAFITO_ENCRYPTION_KEY_PREVIOUS) ? "rotated" : "mismatch";
}

export async function rotateSecrets(sql: Sql): Promise<RotationReport> {
  const report: RotationReport = { key: "ok", resealed: 0, unreadable: 0 };
  setKeyMismatch(false);
  if (!encryptionReady()) return { ...report, key: "missing" };
  const state = await checkKey(sql);
  if (state === "mismatch") {
    setKeyMismatch(true);
    return { ...report, key: "mismatch" };
  }
  for (const store of STORES) {
    for (const entry of await store(sql)) {
      if (!entry.value) continue;
      let next: string | null = null;
      if (entry.plain) next = encrypt(entry.value);
      else {
        try {
          const opened = open(entry.value);
          if (opened.stale) next = encrypt(opened.value);
        } catch {
          report.unreadable += 1;
        }
      }
      if (!next) continue;
      await entry.save(next, entry.value);
      report.resealed += 1;
    }
  }
  // Last, so an interrupted pass starts again from the previous key.
  if (state === "rotated") {
    const current = keyId(process.env.GRAFITO_ENCRYPTION_KEY)!;
    await sql`update app_setting set value = ${current} where key = ${KEY_ID}`;
  }
  retirePublicPrevious();
  return report;
}

const RETRY_MS = 60_000;
let started: Promise<void> | null = null;

/** Once per process (the app and mail-sync); tried again a minute later if the database fails. */
export function rotateSealedSecrets(sql: Sql): Promise<void> {
  started ??= rotateSecrets(sql).then(
    ({ key, resealed, unreadable }) => {
      if (key === "mismatch")
        console.error(
          "[grafito] GRAFITO_ENCRYPTION_KEY no es la clave con la que se cifraron los secretos de " +
            "esta base de datos. No se guardará ninguno hasta recuperarla (docs/OPERATIONS.md).",
        );
      if (resealed) console.info(`[grafito] Secretos cifrados con la clave actual: ${resealed}.`);
      if (unreadable)
        console.warn(`[grafito] Secretos que no abren con ninguna clave: ${unreadable}.`);
      if (key === "ok" && process.env.GRAFITO_ENCRYPTION_KEY_PREVIOUS?.trim())
        console.info("[grafito] Ya se puede quitar GRAFITO_ENCRYPTION_KEY_PREVIOUS.");
    },
    (error: unknown) => {
      console.error("[grafito] No se pudieron volver a cifrar los secretos guardados.", error);
      setTimeout(() => {
        started = null;
        void rotateSealedSecrets(sql);
      }, RETRY_MS).unref();
    },
  );
  return started;
}
