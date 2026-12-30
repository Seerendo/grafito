import type { Sql } from "@/lib/db";
import { claimJob } from "@/server/jobs";
import { moduleOn } from "@/server/switches";
import { tendClocks } from "./clock";
import { tendIntake } from "./intake";
import { sendDesk } from "./mail-out";
import { askHowItWent } from "./outbox";

/**
 * What the service desk does by itself. It runs in the app: the mail service only brings what
 * reaches the mailboxes, and a queue without one answers through the mail of the installation.
 */
export async function tendDesk(sql: Sql): Promise<void> {
  if (!(await moduleOn(sql, "mesa"))) return;
  if (await claimJob(sql, "desk", 60_000)) {
    await askHowItWent(sql);
    // What nobody confirmed was never a request.
    await sql`delete from desk_confirm where created_at < ${Date.now() - 86_400_000}::bigint`;
  }
  await tendClocks(sql);
  await tendIntake(sql);
  await sendDesk(sql);
}
