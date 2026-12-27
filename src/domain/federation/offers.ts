import { z } from "zod";

/**
 * What one instance tells another about something shared with somebody of there
 * (docs/FEDERATION-SHARING-DESIGN.md). The Hub carries it and can only read the ids.
 */

/** Nobody took it in this time. Older letters are not believed either. */
export const OFFER_DAYS = 30;
/** Waiting to be taken, for whoever sends them. */
export const OFFERS_WAITING = 50;
/** Not opened yet, for each person and instance. */
export const REFERENCES_WAITING = 20;
/** In the token of a visit. */
export const OFFERS_BROUGHT = 20;
/** In one change of what is shared. */
export const OFFERS_AT_ONCE = 10;

const TITLE_LETTERS = 120;
/** So that the letter fits (people.ts) whatever the alphabet. */
const TITLE_BYTES = 300;
const NAME_LETTERS = 80;
const NAME_BYTES = 160;
const LOGIN_BYTES = 80;

const seconds = z.number().int().nonnegative();

export const offerSchema = z.object({
  iss: z.uuid(),
  aud: z.uuid(),
  id: z.uuid(),
  offer: z.uuid(),
  at: seconds,
  /** An encrypted `sealedOffer`. */
  sealed: z.string().max(1800),
});

export const withdrawalSchema = z.object({
  iss: z.uuid(),
  aud: z.uuid(),
  id: z.uuid(),
  offer: z.uuid(),
  at: seconds,
});

/** `mark`: of which offer it is, so that nobody passes the same off as theirs. */
export const sealedOffer = z
  .object({
    mark: z.string().max(30),
    /** `chat` and `calendar`: server/federation/invitations.ts. The first one has no title. */
    kind: z.enum(["document", "portfolio", "chat", "calendar"]),
    title: z.string().max(TITLE_LETTERS * 2),
    by: z.string().max(NAME_LETTERS * 2),
    login: z.string().max(80).optional(),
    sub: z.uuid().optional(),
  })
  .refine((value) => Boolean(value.login) !== Boolean(value.sub));
export type SealedOffer = z.infer<typeof sealedOffer>;

/** Text of one line, without what changes the direction or is not seen, and of a known size. */
function line(text: string, letters: number, bytes: number): string {
  const clean = [
    ...text
      .replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim(),
  ].slice(0, letters);
  const size = (part: string[]) => new TextEncoder().encode(part.join("")).length;
  while (size(clean) > bytes) clean.pop();
  return clean.join("").trim();
}
export const offerTitle = (text: string) => line(text, TITLE_LETTERS, TITLE_BYTES);
export const offerName = (text: string) => line(text, NAME_LETTERS, NAME_BYTES);

/** The user somebody has at their instance, as it is written: with the case and the @ left out. */
export function offerLogin(text: string): string {
  const login = text.trim().replace(/^@/, "").toLowerCase();
  const fits = new TextEncoder().encode(login).length <= LOGIN_BYTES;
  return fits && /^[^\s\p{C}]+$/u.test(login) ? login : "";
}

export type OfferState = "sent" | "taken" | "withdrawn" | "ended";
