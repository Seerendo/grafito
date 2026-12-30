import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import { decrypt, encrypt } from "@/server/crypto";

/**
 * What is written of a patient is sealed with a key of that patient, itself sealed with that of the
 * installation (server/crypto.ts), so changing the latter only seals the keys again
 * (server/secret-rotation.ts). It goes tied to its patient and to what it is: moved to another
 * place, it does not open.
 */
export type PatientKey = { id: string; key: Buffer };

export const newKey = (id: string): PatientKey => ({ id, key: randomBytes(32) });
export const sealKey = ({ key }: PatientKey): string => encrypt(key.toString("base64url"));
export const openKey = (id: string, sealed: string): PatientKey => ({
  id,
  key: Buffer.from(decrypt(sealed), "base64url"),
});

const VERSION = "p1";
const tied = (id: string, part: string) => Buffer.from(`clinic:${id}:${part}`);

export function seal({ id, key }: PatientKey, part: string, text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(tied(id, part));
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), data]
    .map((one) => (typeof one === "string" ? one : one.toString("base64url")))
    .join(":");
}

export function unseal({ id, key }: PatientKey, part: string, sealed: string): string {
  const [version, iv, tag, data] = sealed.split(":");
  if (version !== VERSION || !iv || !tag || data === undefined)
    throw new Error("Dato de paciente con formato desconocido.");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"))
    .setAAD(tied(id, part))
    .setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(data, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

/**
 * How a patient is found without their name being written: a digest of each term, with a secret of
 * the installation and apart for each institution.
 */
export async function digester(sql: Sql, institution: string): Promise<(term: string) => string> {
  const read = () => sql<{ secret: string }>`select secret from clinic_secret where id = 'terms'`;
  let [row] = await read();
  if (!row) {
    await sql`insert into clinic_secret (id, secret)
      values ('terms', ${encrypt(randomBytes(32).toString("base64url"))}) on conflict do nothing`;
    [row] = await read();
  }
  const secret = Buffer.from(decrypt(row!.secret), "base64url");
  return (term) =>
    createHmac("sha256", secret)
      .update(`${institution}\n${term}`)
      .digest()
      .subarray(0, 16)
      .toString("base64url");
}
