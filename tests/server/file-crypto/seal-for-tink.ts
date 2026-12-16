import { randomBytes } from "node:crypto";
import { seal, SEGMENT } from "../../../src/server/file-crypto/tink-stream.ts";

/** What vectors.py `open` reads: node --experimental-strip-types seal-for-tink.ts > ours.json */
const pattern = (size: number) => Buffer.from(Uint8Array.from({ length: size }, (_, i) => i % 251));
const out = [];
for (const [segment, sizes] of [
  [128, [0, 1, 71, 72, 73, 183, 184, 185, 1000]],
  [SEGMENT, [0, 65480, 65481, 131000, 131001, 200000, 8 * 1024 * 1024]],
] as const)
  for (const size of sizes) {
    const key = randomBytes(32);
    const aad = randomBytes(40);
    out.push({
      segment,
      size,
      key: key.toString("hex"),
      aad: aad.toString("hex"),
      sealed: seal(key, aad, pattern(size), segment).toString("base64"),
    });
  }
process.stdout.write(JSON.stringify(out));
