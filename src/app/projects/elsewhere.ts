import { type Elsewhere, askPlace } from "@/app/elsewhere";
import { type CitedWork, WORK_PATH, WORK_WAIT_MS, workAnswer } from "@/domain/federation/work";

/** The packages of an instance as it tells them to this person; null when it did not answer. */
export async function askWork(
  place: Elsewhere,
  packages: string[],
  signal: AbortSignal,
): Promise<CitedWork[] | null> {
  const said = await askPlace(
    place,
    {
      kind: "work",
      path: WORK_PATH,
      body: { packages },
      waitMs: WORK_WAIT_MS,
      read: (answer) => workAnswer.parse(answer).packages,
    },
    signal,
  );
  return said.ok ? said.answer : null;
}
