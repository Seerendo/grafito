import { z } from "zod";

/**
 * Searching at another instance (docs/FEDERATION-SEARCH-DESIGN.md): the browser of the person
 * asks it with a pass that their instance signed. No server asks another one, and neither the
 * Hub nor the instance of the person gets the words or what is found.
 */

export const SEARCH_PATH = "/api/federation/search";
export const WORKER_PATH = "/api/federation/search-worker";

/** A pass serves for several searches at one instance. */
export const PASS_SECONDS = 5 * 60;
/** For the browser, and for the vaults there. */
export const WAIT_MS = 8_000;
export const VAULTS_WAIT_MS = 5_000;

export const QUESTION_BYTES = 4 * 1024;
export const ANSWER_BYTES = 64 * 1024;
export const RESULTS = 20;
export const PASSAGES = 3;
/** Of one person, a minute; and at once for all the people of an instance. */
export const PERSON_A_MINUTE = 30;
export const INSTANCE_AT_ONCE = 4;
/** The instances asked together. */
export const TOGETHER = 20;

const seconds = z.number().int().nonnegative();

/** Who asks. Without their name: only searching can be done with it. */
export const passSchema = z.object({
  iss: z.uuid(),
  aud: z.uuid(),
  sub: z.uuid(),
  jti: z.uuid(),
  iat: seconds,
  exp: seconds,
  amr: z.array(z.string().max(10)).max(5),
});
export type SearchPass = z.infer<typeof passSchema>;

export const questionSchema = z.object({ q: z.string().trim().min(2).max(80) });

/** The id of a share or of a document, as each instance makes them. */
export const itemId = z.string().min(1).max(80);

const passage = z.object({
  before: z.string().max(300),
  match: z.string().max(300),
  after: z.string().max(300),
});
const hit = z.object({
  share: itemId,
  doc: itemId,
  title: z.string().max(300),
  kind: z.enum(["markdown", "file"]),
  passages: z.array(passage).max(PASSAGES),
  more: seconds,
});
/** What comes from another instance is checked with this before it is shown. */
export const answerSchema = z.object({
  hits: z.array(hit).max(RESULTS),
  /** Something there did not answer in time. */
  partial: z.boolean(),
});
export type RemoteHit = z.infer<typeof hit>;
export type SearchAnswer = z.infer<typeof answerSchema>;

type Found = {
  id: string;
  shareId: string;
  title: string;
  kind: "markdown" | "file";
  passages: { before: string; match: string; after: string }[];
  more: number;
};

/** The first ones that fit, cut to what the other side takes. */
export function answerOf(found: readonly Found[], partial: boolean): SearchAnswer {
  const hits: RemoteHit[] = [];
  let size = 100;
  for (const item of found.slice(0, RESULTS)) {
    const next: RemoteHit = {
      share: item.shareId,
      doc: item.id,
      title: item.title.slice(0, 300),
      kind: item.kind,
      passages: item.passages.slice(0, PASSAGES).map((one) => ({
        before: one.before.slice(-300),
        match: one.match.slice(0, 300),
        after: one.after.slice(0, 300),
      })),
      more: item.more + Math.max(0, item.passages.length - PASSAGES),
    };
    size += new TextEncoder().encode(JSON.stringify(next)).length + 1;
    if (size > ANSWER_BYTES) break;
    hits.push(next);
  }
  return { hits, partial };
}

/**
 * Asks from a worker, whose own rules let it talk to that one address: the page keeps talking
 * only to its own server. It gives back text, that the page checks. It serves for one question
 * after another (app/elsewhere.ts).
 */
export const WORKER_CODE = `onmessage = async ({ data }) => {
  try {
    const answer = await fetch(data.url, {
      method: "POST", mode: "cors", credentials: "omit", redirect: "error",
      referrerPolicy: "no-referrer", cache: "no-store",
      headers: { "content-type": "application/json", authorization: "Bearer " + data.pass },
      body: JSON.stringify(data.body),
    });
    const reader = answer.body.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > ${ANSWER_BYTES}) { reader.cancel(); postMessage({ status: 200, text: "" }); return; }
      parts.push(value);
    }
    postMessage({ status: answer.status, text: await new Blob(parts).text() });
  } catch {
    postMessage({ status: 0, text: "" });
  }
};
`;
