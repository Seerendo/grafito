import { create } from "zustand";
import { announce, onChatEvent } from "@/app/chat/live";
import { useDesktopWindows } from "@/app/desktop-windows";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { RING_MS, type CallCard, type CallEvent } from "@/domain/calls";
import { copyText } from "@/lib/clipboard";
import { callLeave, callsList } from "@/server/calls.functions";

/**
 * What the calls do with their window closed: they ring, and a conversation says it has one going
 * on. It arrives through the connection of the chat (app/chat/live.ts). The call itself
 * (session.ts, with LiveKit's library) is downloaded when its window opens.
 */

export type Ringing = { call: CallCard; from: string };
/** To enter as soon as the window is there, without asking again. */
export type Intent = { callId: string; mic: boolean; camera: boolean };

type State = {
  ringing: Ringing[];
  /** The call of each conversation, as far as it is known here. */
  open: Record<string, CallCard | null>;
  intent: Intent | null;
  /** The one whose door is on screen: it does not ring as well. */
  looking: string | null;
  /** The one the person is in, in this tab. */
  current: string | null;
};

export const useCallsLive = create<State>(() => ({
  ringing: [],
  open: {},
  intent: null,
  looking: null,
  current: null,
}));

const timers = new Map<string, ReturnType<typeof setTimeout>>();

function quiet(callId: string): void {
  clearTimeout(timers.get(callId));
  timers.delete(callId);
  const { ringing } = useCallsLive.getState();
  if (ringing.some((item) => item.call.id === callId))
    useCallsLive.setState({ ringing: ringing.filter((item) => item.call.id !== callId) });
}

function ring(item: Ringing, left = RING_MS): void {
  const { ringing } = useCallsLive.getState();
  if (left <= 0 || ringing.some((other) => other.call.id === item.call.id)) return;
  useCallsLive.setState({ ringing: [...ringing, item] });
  timers.set(
    item.call.id,
    setTimeout(() => quiet(item.call.id), left),
  );
  announce(
    `call:${item.call.id}`,
    t("{0} te llama", { 0: item.from }),
    item.call.name,
    item.call.id,
  );
}

function heard(event: CallEvent): void {
  if (event.do === "ring") ring({ call: event.call, from: event.from });
  else if (event.do === "quiet" || event.do === "ended") quiet(event.callId);
  else if (event.do === "open") putOpen(event.conversationId, event.call);
}

export const putOpen = (conversationId: string, call: CallCard | null) =>
  useCallsLive.setState((state) => ({ open: { ...state.open, [conversationId]: call } }));

/** Somebody may have called while nothing was heard. */
async function catchUp(): Promise<void> {
  const answer = await callsList().catch(() => null);
  if (!answer?.ok) return;
  const now = Date.now();
  for (const call of answer.calls)
    if (call.ringing)
      ring({ call, from: call.ringing.from }, RING_MS - Math.max(0, now - call.ringing.since));
}

/** Listen for calls while the person may have them. */
export function startCalls(): () => void {
  void catchUp();
  const stop = onChatEvent((event) => {
    if (event.type === "call") heard(event.call);
    else if (event.type === "hello") {
      useCallsLive.setState({ open: {} });
      void catchUp();
    }
  });
  return () => {
    stop();
    leaveCall();
    for (const id of [...timers.keys()]) quiet(id);
  };
}

/** Bring the calls up, at one when it is given; with an intent, straight into it. */
export function openCalls(callId?: string, intent?: Omit<Intent, "callId">): void {
  if (callId) quiet(callId);
  if (callId && intent) useCallsLive.setState({ intent: { callId, ...intent } });
  const windows = useDesktopWindows.getState();
  const view = { kind: "calls" as const, ...(callId ? { call: callId } : {}) };
  const id = windows.open(view);
  if (callId) windows.setView(id, view);
}

let leave: (() => void) | null = null;
/** How to hang up, once the call itself is downloaded (session.ts). */
export const onLeaving = (hangUp: () => void) => {
  leave = hangUp;
};
/** Its window was closed. */
export const leaveCall = () => leave?.();

export function decline(callId: string): void {
  quiet(callId);
  void callLeave({ data: { callId, decline: true } }).catch(() => undefined);
}

export const linkOf = (callId: string) => `${window.location.origin}/calls?call=${callId}`;

export const copyLink = (callId: string) =>
  void copyText(linkOf(callId)).then(() => toast(t("Enlace copiado.")));
