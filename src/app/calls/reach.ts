import { Room } from "livekit-client";
import { callReach } from "@/server/calls.functions";

/** Long enough for a slow network that only lets TCP out. */
const REACH_MS = 12_000;

/**
 * Whether this browser reaches the media ports of here, by entering an empty room for a moment.
 * Null: it is not known. Firefox hides its addresses until the microphone is on (session.ts), so
 * there it would say no without it being so.
 */
export async function reaches(signal: AbortSignal): Promise<boolean | null> {
  if (/\bFirefox\//.test(navigator.userAgent)) return null;
  const given = await callReach().catch(() => null);
  if (!given?.ok || signal.aborted) return null;
  const room = new Room();
  try {
    await room.connect(window.location.origin, given.pass, {
      autoSubscribe: false,
      maxRetries: 0,
      peerConnectionTimeout: REACH_MS,
      rtcConfig: { iceServers: [] },
    });
    return true;
  } catch {
    return signal.aborted ? null : false;
  } finally {
    void room.disconnect();
  }
}
