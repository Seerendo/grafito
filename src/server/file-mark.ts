import { createHash } from "node:crypto";

/**
 * Which version of a file somebody started from, to tell when another one was saved meanwhile.
 * Not the storage key itself, which is nobody's business outside the server.
 */
export const fileMark = (key: string): string =>
  createHash("sha256").update(key).digest("hex").slice(0, 24);
