import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { isLocalInstallation } from "../domain/public-defaults.ts";
import { readOrCreate } from "./install-secrets.ts";

/**
 * LiveKit, the server the pictures and sounds of the calls go through (the `livekit` service).
 * Grafito asks it to open and close rooms and signs the pass of each person; nothing else has the
 * key. Relative imports support Node tests.
 */

const ISSUER = "grafito";
/** A pass is only for entering: LiveKit renews it while the person stays. */
const PASS_SECONDS = 120;
const ASK_MS = 5_000;

export const callsDir = () =>
  process.env.GRAFITO_CALLS_DIR?.trim() || join(process.cwd(), ".data", "calls");

/** Where LiveKit is, seen from here; null: there are no calls in this installation. */
export const livekitUrl = () => process.env.CALLS_URL?.trim().replace(/\/+$/, "") || null;

const read = new Map<string, string>();
function secret(name: string, write?: (random: string) => string): string {
  const file = `${callsDir()}/${name}`;
  let value = read.get(file);
  if (!value) read.set(file, (value = readOrCreate(callsDir(), name, write)));
  return value;
}

/** The key LiveKit reads from the same file (docker-compose.yml, `key_file`). */
const key = () => secret("keys.yaml", (random) => `${ISSUER}: ${random}`).slice(ISSUER.length + 2);
/** What the recorder knows Grafito by. */
export const recorderToken = () => secret("recorder-token");

/** Written on start: LiveKit and the recorder wait for them. */
export function ensureCallKeys(): void {
  if (!livekitUrl()) return;
  try {
    key();
    recorderToken();
  } catch (error) {
    console.error("[calls] the keys could not be written:", error);
  }
}

const b64 = (value: string) => Buffer.from(value).toString("base64url");
const hmac = (text: string) => createHmac("sha256", key()).update(text).digest();

function sign(claims: Record<string, unknown>, seconds: number): string {
  const now = Math.floor(Date.now() / 1000);
  const text = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(
    JSON.stringify({ iss: ISSUER, nbf: now, exp: now + seconds, ...claims }),
  )}`;
  return `${text}.${hmac(text).toString("base64url")}`;
}

/** What lets one person into one call, for two minutes. */
export const passFor = (room: string, person: { id: string; name: string }) =>
  sign(
    {
      sub: person.id,
      name: person.name,
      video: {
        room,
        roomJoin: true,
        canSubscribe: true,
        canPublish: true,
        canPublishSources: ["camera", "microphone", "screen_share", "screen_share_audio"],
        // The chat and the raised hands go through Grafito, which knows who is who.
        canPublishData: false,
        canUpdateOwnMetadata: false,
      },
    },
    PASS_SECONDS,
  );

/** Into a room for testing: nothing is sent nor heard there. */
export const passForTest = (room: string) =>
  sign(
    {
      sub: room,
      video: { room, roomJoin: true, canSubscribe: true, canPublish: false, canPublishData: false },
    },
    PASS_SECONDS,
  );

/** The recorder hears and sees one call, and nobody sees it. */
export const passForRecorder = (room: string, recordingId: string) =>
  sign(
    {
      sub: `recorder-${recordingId}`,
      kind: "egress",
      video: {
        room,
        roomJoin: true,
        canSubscribe: true,
        canPublish: false,
        canPublishData: false,
        hidden: true,
        recorder: true,
      },
    },
    PASS_SECONDS,
  );

export class MediaError extends Error {}

async function ask<T>(method: string, body: Record<string, unknown>): Promise<T | null> {
  const url = livekitUrl();
  if (!url) throw new MediaError("no media server");
  const room = body.room ?? body.name;
  const pass = sign({ video: { roomCreate: true, roomList: true, roomAdmin: true, room } }, 60);
  const response = await fetch(`${url}/twirp/livekit.RoomService/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${pass}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ASK_MS),
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) throw new MediaError(`${method}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

type Track = { sid: string; source?: string; muted?: boolean };
export type Inside = {
  sid: string;
  identity: string;
  tracks?: Track[];
  permission?: { hidden?: boolean };
};

/** What the calls ask of LiveKit; the tests bring their own. */
export const livekit = {
  async open(room: string): Promise<void> {
    await ask("CreateRoom", { name: room, empty_timeout: 120, departure_timeout: 60 });
  },
  /** One for a moment, that is no call: to see whether a browser reaches it. */
  async openTest(room: string): Promise<void> {
    await ask("CreateRoom", {
      name: room,
      empty_timeout: 20,
      departure_timeout: 1,
      max_participants: 1,
    });
  },
  async close(room: string): Promise<void> {
    await ask("DeleteRoom", { room });
  },
  /** The names of the rooms there are. */
  async rooms(): Promise<Set<string>> {
    const answer = await ask<{ rooms?: { name: string }[] }>("ListRooms", {});
    return new Set((answer?.rooms ?? []).map((room) => room.name));
  },
  /** Who is in a room, recorders aside. */
  async inside(room: string): Promise<Inside[]> {
    const answer = await ask<{ participants?: Inside[] }>("ListParticipants", { room });
    return (answer?.participants ?? []).filter((person) => !person.permission?.hidden);
  },
  /** Out, and the pass they had no longer works. */
  async remove(room: string, identity: string): Promise<void> {
    await ask("RemoveParticipant", {
      room,
      identity,
      revoke_token_ts: String(Math.floor(Date.now() / 1000)),
    });
  },
  /** Silence a person's microphone; only they can turn it on again. */
  async mute(room: string, identity: string): Promise<void> {
    const person = await ask<Inside>("GetParticipant", { room, identity });
    for (const track of person?.tracks ?? [])
      if (track.source === "MICROPHONE" && !track.muted)
        await ask("MutePublishedTrack", { room, identity, track_sid: track.sid, muted: true });
  },
};
export type Media = typeof livekit;

export type Hook = {
  event: string;
  room?: { name: string };
  participant?: Inside;
};

/** What LiveKit tells, once it proves that it is LiveKit and that nobody changed it. */
export function readHook(authorization: string | null, body: string): Hook | null {
  const [head, claims, signature, more] = (authorization ?? "").split(".");
  if (!head || !claims || !signature || more !== undefined) return null;
  const given = Buffer.from(signature, "base64url");
  const wanted = hmac(`${head}.${claims}`);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
  try {
    const { alg } = JSON.parse(Buffer.from(head, "base64url").toString()) as { alg?: string };
    const said = JSON.parse(Buffer.from(claims, "base64url").toString()) as {
      iss?: string;
      exp?: number;
      sha256?: string;
    };
    if (alg !== "HS256" || said.iss !== ISSUER || !said.exp || said.exp * 1000 < Date.now())
      return null;
    if (said.sha256 !== createHash("sha256").update(body).digest("base64")) return null;
    return JSON.parse(body) as Hook;
  } catch {
    return null;
  }
}

/** The calls would only work on the server itself: nobody was told its address (docs/CALLS.md). */
export function networkWarning(env: Record<string, string | undefined> = process.env): string {
  const address = env.CALLS_NODE_IP?.trim() || "127.0.0.1";
  if (env.CALLS_HOST_NETWORK === "true" || isLocalInstallation(env.BETTER_AUTH_URL)) return "";
  return /^(127\.|::1$|localhost$)/.test(address)
    ? "Falta decir en qué dirección recibe el servidor el vídeo (CALLS_NODE_IP). Hasta entonces, las videollamadas solo se ven en el propio servidor."
    : "";
}
