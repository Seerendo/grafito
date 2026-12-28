import { z } from "zod";
import { hubAddress } from "./join-code.ts";
import { OFFERS_BROUGHT } from "./offers.ts";
import { itemId } from "./search.ts";

/**
 * People of one instance in another (docs/FEDERATION-PEOPLE-DESIGN.md): what two instances sign for
 * each other, and what of it goes through the Hub, which can neither read more nor change it.
 */

/** A visit lasts this long, however it is used: then their instance is asked again. */
export const VISIT_SECONDS = 8 * 3600;
/** Without news of the Hub an introduction is worth this much. */
export const RENEWAL_SECONDS = 24 * 3600;
/** How long whoever goes to another instance has to come back from it. */
export const JOURNEY_SECONDS = 5 * 60;
/** How long the token that says who they are lives, and how far apart two clocks may be. */
export const TOKEN_SECONDS = 60;
export const SKEW_SECONDS = 30;

export const PEERS = 100;
export const LETTERS = 50;
/** Of the changes of a key, those that go with a card. Whoever missed more compares it again. */
export const CARD_KEYS = 3;
export const WAITING = 100;
export const WAITING_DAYS = 7;

const seconds = z.number().int().nonnegative();
const signed = z.string().max(2000);
/** 256 bits, in base64url. */
export const randomValue = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** https, or this same machine, where a browser takes plain http for safe too. */
export function instanceAddress(value: string): string | null {
  const address = hubAddress(value);
  if (address) return address;
  try {
    const url = new URL(value.trim());
    const here = url.hostname === "localhost" || url.hostname.endsWith(".localhost");
    return url.protocol === "http:" && here && url.pathname === "/" && !url.search && !url.hash
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

/** What an instance says of itself. `at`: the day, so that it only changes when something does. */
export const cardSchema = z.object({
  instanceId: z.uuid(),
  name: z.string().trim().min(1).max(80),
  url: z
    .string()
    .max(300)
    .refine((value) => instanceAddress(value) === value),
  publicKey: randomValue,
  /** What is only for it is encrypted with this one. An instance of before has none. */
  sealKey: randomValue.optional(),
  /** It answers a search of the people it takes (search.ts). An instance of before does not. */
  search: z.literal(true).optional(),
  /** It says what is new, and takes invitations to talk (news.ts). The same. */
  news: z.literal(true).optional(),
  /** It shows its calendars, and takes those that are shared (calendars.ts). The same. */
  calendars: z.literal(true).optional(),
  /** It answers for the packages of its projects that are cited elsewhere (work.ts). The same. */
  projects: z.literal(true).optional(),
  at: seconds,
});
export type Card = z.infer<typeof cardSchema>;

/** Who somebody is, for one instance and one visit. The names are those of OpenID Connect. */
export const personSchema = z.object({
  iss: z.uuid(),
  aud: z.uuid(),
  sub: z.uuid(),
  nonce: randomValue,
  jti: z.uuid(),
  iat: seconds,
  exp: seconds,
  auth_time: seconds,
  amr: z.array(z.string().max(10)).max(5),
  name: z.string().max(200),
  /** What was offered to them there (offers.ts), as their instance keeps it. */
  offers: z.array(z.uuid()).max(OFFERS_BROUGHT).default([]),
});
export type Person = z.infer<typeof personSchema>;

/**
 * What somebody comes to: something offered, a document found by searching from their instance, a
 * conversation, a day of a calendar, or a call.
 */
export const goingSchema = z.object({
  offer: z.uuid().optional(),
  item: z.object({ share: itemId, doc: itemId }).optional(),
  conversation: itemId.optional(),
  calendar: z
    .object({
      id: itemId,
      day: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    })
    .optional(),
  call: itemId.optional(),
});

export type Going = z.infer<typeof goingSchema>;

/** `sub`: whose visits are over; null, everybody's. */
export const endingSchema = z.object({
  iss: z.uuid(),
  aud: z.uuid(),
  id: z.uuid(),
  sub: z.uuid().nullable(),
  at: seconds,
});
/** The letter `re` is known, whatever came of it. */
export const endedSchema = z.object({ iss: z.uuid(), aud: z.uuid(), id: z.uuid(), re: z.uuid() });

const cardAndKeys = z.object({
  card: z.string().max(1500),
  keys: z.array(z.string().max(1000)).max(CARD_KEYS),
});

/** In a heartbeat. Without a card, the instance takes no part. */
export const peopleToldSchema = z.object({
  card: cardAndKeys.nullable(),
  letters: z.array(z.object({ id: z.uuid(), to: z.uuid(), token: signed })).max(LETTERS),
  /** Of the introductions it holds, as the Hub gave it. */
  known: z.string().max(64),
});
export type PeopleTold = z.infer<typeof peopleToldSchema>;

/** In its answer. `peers`: all the introductions, or null when they are those it holds. */
export const peopleNewsSchema = z.object({
  digest: z.string().max(64),
  peers: z
    .array(cardAndKeys.extend({ id: z.uuid() }))
    .max(PEERS)
    .nullable(),
  letters: z.array(z.object({ from: z.uuid(), token: signed })).max(LETTERS),
});
export type PeopleNews = z.infer<typeof peopleNewsSchema>;

/** Why somebody does not come in, for the screen: never which check a false token failed. */
export const ARRIVAL_ERRORS = {
  journey: "Ese ingreso venció o empezó en otro navegador. Vuelve a intentarlo.",
  closed_door: "Esta instancia no recibe ahora a personas de esa otra.",
  invalid: "No se pudo comprobar quién eres. Vuelve a intentarlo.",
  second_factor:
    "Esta instancia pide el segundo factor. Actívalo en la tuya, en Cuenta, y vuelve a entrar.",
  closed: "Esta instancia cerró tu acceso.",
  full: "Hay demasiadas personas por aprobar. Prueba más tarde.",
} as const;
export type ArrivalError = keyof typeof ARRIVAL_ERRORS;
