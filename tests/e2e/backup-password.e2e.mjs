/**
 * Another BACKUP_PASSWORD on copies there already were: they go apart, whole, and everything is
 * copied again with the new one. In a volume and a bucket of its own, on the local test stack
 * (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_COMPOSE="docker compose -p grafito-e2e -f docker-compose.test.yml" \
 *   node --test tests/e2e/backup-password.e2e.mjs
 */
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { AwsClient } from "aws4fetch";

const compose =
  process.env.E2E_COMPOSE ?? "docker compose -p grafito-e2e -f docker-compose.test.yml";
const stamp = Date.now().toString(36);
const bucket = `copias-${stamp}`;
const volume = `grafito-e2e-copias-${stamp}`;
const S3 = `http://127.0.0.1:19000/${bucket}`;
const [one, two] = [1, 2].map(() => randomBytes(16).toString("hex"));
const s3 = new AwsClient({
  accessKeyId: "grafito",
  secretAccessKey: "grafito-secret",
  service: "s3",
  region: "us-east-1",
});

const copies = (password, script) => {
  const { stdout, stderr, status } = spawnSync(
    `${compose} run --rm -T --no-deps -e BACKUP_PASSWORD -e S3_BUCKET=${bucket} -v ${volume}:/backups --entrypoint sh backup`,
    {
      shell: true,
      input: script,
      encoding: "utf8",
      env: { ...process.env, BACKUP_PASSWORD: password },
    },
  );
  return { said: `${stdout}${stderr}`, status };
};
/** A file of the set as that password reads it. */
const reads = (password, set, name) =>
  copies(
    password,
    `export RCLONE_CONFIG_SAFE_TYPE=crypt RCLONE_CONFIG_SAFE_REMOTE=/backups/${set} \
       RCLONE_CONFIG_SAFE_FILENAME_ENCRYPTION=off RCLONE_CONFIG_SAFE_DIRECTORY_NAME_ENCRYPTION=false \
       RCLONE_CONFIG_SAFE_PASSWORD=$(rclone obscure "$BACKUP_PASSWORD")
     rclone cat safe:files/${name}`,
  ).said;

before(async () => {
  execSync(`docker volume create ${volume}`);
  assert.ok((await s3.fetch(S3, { method: "PUT" })).ok, "the bucket");
  for (const name of ["uno.txt", "dos.txt"])
    assert.ok((await s3.fetch(`${S3}/${name}`, { method: "PUT", body: `Texto de ${name}` })).ok);
});
after(async () => {
  for (const name of ["uno.txt", "dos.txt"]) await s3.fetch(`${S3}/${name}`, { method: "DELETE" });
  await s3.fetch(S3, { method: "DELETE" });
  execSync(`docker volume rm ${volume}`);
});

test("the same password goes on with the same set", () => {
  assert.equal(copies(one, "grafito-backup now").status, 0);
  const again = copies(one, "grafito-backup now; ls /backups");
  assert.equal(again.status, 0, again.said);
  assert.doesNotMatch(again.said, /encrypted-until/);
  assert.match(reads(one, "encrypted", "uno.txt"), /Texto de uno/);
});

test("with another one the set there was goes apart, and all is copied again", () => {
  const { said, status } = copies(two, "grafito-backup now; ls /backups");
  assert.equal(status, 0, said);
  const [apart] = said.match(/encrypted-until-\d{8}-\d{6}/) ?? [];
  assert.ok(apart, said);
  for (const name of ["uno.txt", "dos.txt"]) {
    assert.match(reads(two, "encrypted", name), new RegExp(`Texto de ${name}`));
    assert.match(reads(one, apart, name), new RegExp(`Texto de ${name}`), "the old one is whole");
  }
  const more = copies(two, "grafito-backup now; ls -d /backups/encrypted-until-* | wc -l");
  assert.match(more.said, /^1$/m, "once");
});

test("a secret of another password does not stop the check halfway", () => {
  const { said } = copies(
    two,
    "cp /backups/encrypted-until-*/secrets/GRAFITO_ENCRYPTION_KEY.bin /backups/encrypted/secrets/GRAFITO_ENCRYPTION_KEY.until-x.bin; grafito-backup check",
  );
  assert.match(said, /until-x was kept with another BACKUP_PASSWORD/);
  assert.match(said, /key: matches \(GRAFITO_ENCRYPTION_KEY\)/);
  assert.match(said, /check (OK|FAILED)/, "it gets to the end");
});
