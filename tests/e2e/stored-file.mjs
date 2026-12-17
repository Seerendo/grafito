/**
 * A file's contents straight from the test stack's bucket, plain or encrypted: the suites must
 * pass the same with encryption on. Encrypted ones are opened with the installation's key.
 */
import { execSync } from "node:child_process";
import { AwsClient } from "aws4fetch";
import { openRange } from "../../src/server/file-crypto/file-format.ts";
import { localProvider, unwrapFileKey } from "../../src/server/file-crypto/file-keys.ts";
import { readRecoveryCode } from "../../src/server/file-crypto/master-key-file.ts";

const compose =
  process.env.E2E_COMPOSE ?? "docker compose -p grafito-e2e -f docker-compose.test.yml";
const bucket = (process.env.E2E_S3 ?? "http://127.0.0.1:19000/grafito").replace(/\/+$/, "");
const s3 = new AwsClient({
  accessKeyId: process.env.S3_ACCESS_KEY ?? "grafito",
  secretAccessKey: process.env.S3_SECRET_KEY ?? "grafito-secret",
  service: "s3",
  region: process.env.S3_REGION ?? "us-east-1",
});

let keys;

/** Contents of a storage key, or null when the bucket has nothing for it. */
export async function storedFile(query, key) {
  const [row] = await query(`select * from blob_crypto where storage_key = $1`, [key]);
  const response = await s3.fetch(`${bucket}/${row?.location ?? key}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`object ${key}: ${response.status}`);
  const object = Buffer.from(await response.arrayBuffer());
  if (!row) return object;
  keys ??= localProvider(
    execSync(`${compose} exec -T app cat /app/.data/secrets/files-master-key`, { encoding: "utf8" })
      .trim()
      .split("\n")
      .map(readRecoveryCode),
  );
  const manifest = { storageKey: key, parts: JSON.parse(row.parts), sha256: row.sha256 };
  const { fileKey } = await unwrapFileKey(keys, row.sealed_key, manifest);
  const read = async function* (from, to) {
    yield object.subarray(from, to);
  };
  const pieces = [];
  for await (const piece of openRange(fileKey, manifest, read)) pieces.push(piece);
  return Buffer.concat(pieces);
}
