import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";

// Apart from files.ts: the mail service, which is built by itself, uploads too and has no session.

export const newWorkKey = (userId: string) => `work/${userId}/${randomUUID()}`;
export const isWorkKey = (key: string) => key.startsWith("work/");

/** Whether an upload is theirs and still going on: once written down it is not written again. */
export async function mayUploadWork(sql: Sql, userId: string, key: string): Promise<boolean> {
  if (!key.startsWith(`work/${userId}/`) || key.includes("..")) return false;
  return !(await sql`select 1 from work_file where storage_key = ${key}`)[0];
}
