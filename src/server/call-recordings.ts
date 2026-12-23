import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { CallRecording } from "../domain/calls.ts";
import type { NoticeTarget } from "../domain/notices.ts";
import type { Sql } from "@/lib/db";
import { abortUpload, blobSize, finishUpload, startUpload, uploadPart } from "./blobs.ts";
import { CallError, insiderOf, readLimits, recordingOf, sayInside } from "./calls.ts";
import type { Actor } from "./chat.ts";
import { passForRecorder, recorderToken } from "./livekit.ts";
import { notice } from "./notices.ts";

/**
 * Recordings of the calls. The recorder (docker/call-recorder) enters the call and hands the file
 * over in parts, which go straight to the storage: the file is never whole in memory nor in this
 * process. The room left is looked at before and while it records; when it runs out, what was
 * recorded is kept. When the recorder goes silent, it is closed with the parts that arrived.
 */

/** Without this much room a recording does not start. */
export const LEAST_ROOM = 50 * 1024 * 1024;
/** Stops with this much left: what is on its way still has to fit. */
export const LAST_ROOM = 24 * 1024 * 1024;
/** Silent for this long, the recorder is gone. */
const SILENT_MS = 90_000;
const MAX_PARTS = 10_000;
const RECORDER_MS = 20_000;

export const RECORDING_MIME = "video/webm";

export type Place = { ownerId: string; portfolioId: string | null };

/** What the vault does for a recording (call-storage.ts); the tests bring their own. */
export type Vault = {
  newKey: (ownerId: string) => string;
  /** Where the person may keep it now, or why not. */
  place: (
    sql: Sql,
    userId: string,
    to: { shareId: string | null; portfolioId: string | null },
  ) => Promise<Place | string>;
  /** Why so many bytes do not fit, or null. */
  room: (sql: Sql, place: Place, userId: string, bytes: number) => Promise<string | null>;
  /** Write down the document that holds the file. */
  register: (
    sql: Sql,
    place: Place,
    userId: string,
    file: { id: string; title: string; key: string; size: number },
  ) => Promise<void>;
  /** The same file as the person's own; its key. */
  copy: (sql: Sql, key: string, userId: string) => Promise<string>;
};

/** The recorder, asked over the network of the containers. */
export const recorder = {
  async start(id: string, callId: string, secret: string): Promise<"ok" | "full"> {
    const status = await askRecorder("POST", "/recordings", {
      id,
      secret,
      token: passForRecorder(callId, id),
    });
    if (status === 429) return "full";
    if (status !== 200) throw new Error(`the recorder answered ${status}`);
    return "ok";
  },
  async stop(id: string): Promise<void> {
    await askRecorder("DELETE", `/recordings/${id}`);
  },
};
export type Recorder = typeof recorder;

export const recorderUrl = () => process.env.CALLS_RECORDER_URL?.trim().replace(/\/+$/, "") || null;

async function askRecorder(method: string, path: string, body?: unknown): Promise<number> {
  const url = recorderUrl();
  if (!url) throw new Error("no recorder");
  const response = await fetch(url + path, {
    method,
    headers: {
      authorization: `Bearer ${recorderToken()}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(RECORDER_MS),
  });
  await response.body?.cancel();
  return response.status;
}

type Row = {
  id: string;
  call_id: string;
  user_id: string;
  owner_id: string;
  portfolio_id: string | null;
  share_id: string | null;
  title: string;
  storage_key: string;
  upload_id: string;
  secret_hash: string;
  state: "starting" | "going" | "stopping" | "saving" | "saved" | "failed";
  bytes: number;
  reason: string;
  document_id: string | null;
};

const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");

const tellRecording = async (sql: Sql, callId: string, stopped?: string) =>
  sayInside(sql, callId, {
    do: "recording",
    callId,
    recording: await recordingOf(sql, callId),
    ...(stopped ? { stopped } : {}),
  });

export async function startRecording(
  sql: Sql,
  actor: Actor,
  callId: string,
  to: { shareId: string | null; portfolioId: string | null; title: string },
  vault: Vault,
  service: Recorder = recorder,
): Promise<CallRecording> {
  await insiderOf(sql, callId, actor.id, true);
  if (await recordingOf(sql, callId)) throw new CallError("Esta videollamada ya se está grabando.");
  const limits = await readLimits(sql);
  if (!limits.recordings) throw new CallError("Las grabaciones están desactivadas.");
  const place = await vault.place(sql, actor.id, to);
  if (typeof place === "string") throw new CallError(place);
  const full = await vault.room(sql, place, actor.id, LEAST_ROOM);
  if (full) throw new CallError(full);

  const id = randomUUID();
  const secret = randomBytes(32).toString("base64url");
  const key = vault.newKey(place.ownerId);
  const uploadId = await startUpload(sql, key, RECORDING_MIME);
  const drop = () => abortUpload(sql, key, uploadId).catch(() => undefined);
  const now = Date.now();
  try {
    await sql.transaction(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('call-recordings', 0))`;
      const count = await tx<{ n: number }>`
        select count(*)::int as n from call_recording where state in ('starting', 'going', 'stopping')
      `;
      if (Number(count[0]?.n) >= limits.recordings)
        throw new CallError(
          "Ya se están grabando otras videollamadas. Inténtalo dentro de un rato.",
        );
      const rows = await tx`
        insert into call_recording (id, call_id, user_id, owner_id, portfolio_id, share_id, title,
          storage_key, upload_id, secret_hash, started_at, beat_at)
        values (${id}, ${callId}, ${actor.id}, ${place.ownerId}, ${place.portfolioId}, ${to.shareId},
          ${to.title}, ${key}, ${uploadId}, ${hashOf(secret)}, ${now}, ${now})
        on conflict do nothing returning id
      `;
      if (!rows.length) throw new CallError("Esta videollamada ya se está grabando.");
    });
  } catch (error) {
    await drop();
    throw error;
  }
  let started: "ok" | "full" | null = null;
  try {
    started = await service.start(id, callId, secret);
  } catch (error) {
    console.error("[calls] the recorder did not start:", error);
  }
  if (started !== "ok") {
    await sql`
      update call_recording set state = 'failed', ended_at = ${Date.now()} where id = ${id}
    `;
    await drop();
    throw new CallError(
      started === "full"
        ? "Ya se están grabando otras videollamadas. Inténtalo dentro de un rato."
        : "El servicio de grabación no responde.",
    );
  }
  await sql`update call_recording set state = 'going' where id = ${id} and state = 'starting'`;
  await tellRecording(sql, callId);
  return { id, state: "going", by: actor.name, startedAt: now };
}

/** Whoever runs the call, or asked for it, stops it. */
export async function stopRecording(
  sql: Sql,
  userId: string,
  callId: string,
  service: Recorder = recorder,
): Promise<void> {
  const rows = await sql<Row>`
    select * from call_recording
    where call_id = ${callId} and state in ('starting', 'going', 'stopping')
  `;
  const row = rows[0];
  if (!row) return;
  if (row.user_id !== userId) await insiderOf(sql, callId, userId, true);
  await sql`update call_recording set state = 'stopping' where id = ${row.id} and state <> 'saving'`;
  await tellRecording(sql, callId);
  // If it does not hear now, it hears it with its next word.
  await service.stop(row.id).catch((error: unknown) => console.error("[calls]", error));
}

// ── What the recorder says ───────────────────────────────────────────────────

/** The recording whoever asks is making; null: it is not theirs, or it is closed. */
export async function recordingFor(
  sql: Sql,
  id: string,
  authorization: string | null,
): Promise<Row | null> {
  const secret = /^Bearer (.+)$/.exec(authorization ?? "")?.[1];
  if (!secret) return null;
  const rows = await sql<Row>`
    select * from call_recording where id = ${id} and state in ('starting', 'going', 'stopping')
  `;
  const row = rows[0];
  if (!row) return null;
  return timingSafeEqual(Buffer.from(hashOf(secret)), Buffer.from(row.secret_hash)) ? row : null;
}

export async function takePart(sql: Sql, row: Row, part: number, bytes: Uint8Array): Promise<void> {
  if (!Number.isInteger(part) || part < 1 || part > MAX_PARTS || !bytes.byteLength)
    throw new CallError("Parte no válida.");
  const etag = await uploadPart(sql, row.storage_key, row.upload_id, part, bytes);
  await sql`
    insert into call_recording_part (recording_id, part, etag, size)
    values (${row.id}, ${part}, ${etag}, ${bytes.byteLength})
    on conflict (recording_id, part) do update set etag = excluded.etag, size = excluded.size
  `;
  await sql`update call_recording set beat_at = ${Date.now()} where id = ${row.id}`;
}

/** It goes on; the answer is why it must stop, if it must. */
export async function takeBeat(
  sql: Sql,
  row: Row,
  at: { bytes: number; ms: number },
  vault: Vault,
): Promise<string | null> {
  await sql`
    update call_recording set beat_at = ${Date.now()}, bytes = ${at.bytes}, ms = ${at.ms}
    where id = ${row.id}
  `;
  if (row.state === "stopping") return "asked";
  const place = { ownerId: row.owner_id, portfolioId: row.portfolio_id };
  if (!(await vault.room(sql, place, row.user_id, at.bytes + LAST_ROOM))) return null;
  await sql`
    update call_recording set state = 'stopping', reason = 'space'
    where id = ${row.id} and state in ('starting', 'going')
  `;
  await tellRecording(sql, row.call_id, "space");
  return "space";
}

/** The recorder is done: the file is put together and becomes a document. */
export async function takeEnd(
  sql: Sql,
  row: Row,
  end: { bytes: number; ms: number; broken: boolean },
  vault: Vault,
): Promise<void> {
  await sql`update call_recording set bytes = ${end.bytes}, ms = ${end.ms} where id = ${row.id}`;
  await close(sql, row, vault, end.broken);
}

/** Only one gets to close it; from here the call may have another recording. */
async function close(sql: Sql, row: Row, vault: Vault, broken: boolean): Promise<void> {
  const claimed = await sql<Row>`
    update call_recording set state = 'saving', beat_at = ${Date.now()},
      reason = case when reason = '' and ${broken}::boolean then 'broken' else reason end
    where id = ${row.id} and state in ('starting', 'going', 'stopping') returning *
  `;
  if (!claimed[0]) return;
  await tellRecording(
    sql,
    row.call_id,
    row.state === "stopping" ? undefined : broken ? "broken" : undefined,
  );
  await save(sql, claimed[0], vault);
}

async function save(sql: Sql, row: Row, vault: Vault): Promise<void> {
  const alive = setInterval(() => {
    void sql`update call_recording set beat_at = ${Date.now()} where id = ${row.id}`.catch(
      () => undefined,
    );
  }, SILENT_MS / 3);
  alive.unref?.();
  try {
    const saved = await keep(sql, row, vault);
    await sql`
      update call_recording set state = ${saved ? "saved" : "failed"}, ended_at = ${Date.now()},
        document_id = ${saved?.id ?? null}, bytes = ${saved?.size ?? 0} where id = ${row.id}
    `;
    await sql`delete from call_recording_part where recording_id = ${row.id}`;
    await tellOwner(
      sql,
      row,
      !saved ? "recording-lost" : row.reason ? "recording-cut" : "recording",
      saved ? { item: { kind: "document", ownerId: saved.ownerId, id: saved.id } } : callsView,
    );
  } catch (error) {
    // Left as it is: tendRecordings tries again.
    console.error("[calls] a recording could not be saved:", error);
  } finally {
    clearInterval(alive);
  }
}

const callsView: NoticeTarget = { view: { kind: "calls" } };

const tellOwner = (
  sql: Sql,
  row: Row,
  kind: "recording" | "recording-cut" | "recording-lost",
  target: NoticeTarget,
) => notice(sql, { kind, actorId: "", actor: "", title: row.title, people: [row.user_id], target });

/** The parts up to the first one missing: what comes after it cannot be played. */
export const untilGap = <T extends { part: number }>(rows: readonly T[]): T[] =>
  rows.filter((item, index) => Number(item.part) === index + 1);

async function keep(
  sql: Sql,
  row: Row,
  vault: Vault,
): Promise<{ id: string; ownerId: string; size: number } | null> {
  // Put together already by a process that did not get to write it down.
  let size = await blobSize(sql, row.storage_key);
  if (!size) {
    const rows = await sql<{ part: number; etag: string }>`
      select part, etag from call_recording_part where recording_id = ${row.id} order by part
    `;
    const parts = untilGap(rows);
    if (!parts.length) {
      await abortUpload(sql, row.storage_key, row.upload_id).catch(() => undefined);
      return null;
    }
    size = await finishUpload(sql, row.storage_key, row.upload_id, parts);
  }
  const file = { id: row.id, title: row.title, size };
  // Asked again: the person may have lost the place meanwhile. Then it is kept in their own vault.
  const place = await vault.place(sql, row.user_id, {
    shareId: row.share_id,
    portfolioId: row.portfolio_id,
  });
  if (typeof place !== "string" && place.ownerId === row.owner_id) {
    await vault.register(sql, place, row.user_id, { ...file, key: row.storage_key });
    return { id: row.id, ownerId: place.ownerId, size };
  }
  const key = await vault.copy(sql, row.storage_key, row.user_id);
  await vault.register(sql, { ownerId: row.user_id, portfolioId: null }, row.user_id, {
    ...file,
    key,
  });
  return { id: row.id, ownerId: row.user_id, size };
}

/** Recordings whose recorder went silent, and those that were being saved when Grafito stopped. */
export async function tendRecordings(sql: Sql, vault: Vault, now = Date.now()): Promise<void> {
  const rows = await sql<Row>`
    select * from call_recording
    where state in ('starting', 'going', 'stopping', 'saving') and beat_at < ${now - SILENT_MS}
  `;
  for (const row of rows) {
    if (row.state !== "saving") {
      await close(sql, row, vault, true);
      continue;
    }
    const claimed = await sql<Row>`
      update call_recording set beat_at = ${Date.now()}
      where id = ${row.id} and state = 'saving' and beat_at < ${now - SILENT_MS} returning *
    `;
    if (claimed[0]) await save(sql, claimed[0], vault);
  }
}

/** Before an account is deleted: what it is recording is let go. */
export async function dropRecordings(
  sql: Sql,
  userId: string,
  service: Recorder = recorder,
): Promise<void> {
  const rows = await sql<Row>`
    delete from call_recording where (user_id = ${userId} or owner_id = ${userId})
      and state in ('starting', 'going', 'stopping') returning *
  `;
  for (const row of rows) {
    await service.stop(row.id).catch(() => undefined);
    await abortUpload(sql, row.storage_key, row.upload_id).catch(() => undefined);
  }
}
