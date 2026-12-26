import {
  ConnectionQuality,
  DisconnectReason,
  MediaDeviceFailure,
  Room,
  RoomEvent,
  ScreenSharePresets,
  Track,
  VideoPresets,
  VideoQuality,
  type LocalTrack,
  type LocalTrackPublication,
  type Participant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type TrackPublication,
} from "livekit-client";
import { create } from "zustand";
import { choose, useChoices } from "@/app/calls/choices";
import { onLeaving, useCallsLive } from "@/app/calls/live";
import { onChatEvent, useChatLive } from "@/app/chat/live";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import {
  arrange,
  planFor,
  runsCall,
  screenKbps,
  withPerson,
  type Call,
  type CallEvent,
  type Plan,
} from "@/domain/calls";
import { callEnter, callLeave, callPerson, callSay, callState } from "@/server/calls.functions";

/**
 * The call the person is in: only one at a time in a browser. It lives here and not in its window,
 * so it goes on while the window is minimized. Who is in it, their pictures and their sounds come
 * from LiveKit; the chat, the raised hands, who runs it and the recording, from Grafito.
 */

export type Picture = {
  pub: TrackPublication;
  /** Null until it arrives. */
  track: Track | null;
};

export type Seat = {
  id: string;
  name: string;
  me: boolean;
  speaking: boolean;
  mic: boolean;
  camera: Picture | null;
  screen: Picture | null;
  /** Their connection is bad. */
  poor: boolean;
};

export type Phase =
  | "none"
  /** Asking Grafito and connecting to LiveKit. */
  | "entering"
  /** At the door, until who runs it opens. */
  | "waiting"
  /** It is being recorded: whoever comes from another instance says first whether they enter. */
  | "recorded"
  | "in"
  /** Over, or it could not be; `said` tells why. */
  | "ended";

type State = {
  phase: Phase;
  callId: string | null;
  name: string;
  call: Call | null;
  seats: Seat[];
  /** Who of the others speaks, or was the last to. */
  speaker: string | null;
  mic: boolean;
  camera: boolean;
  screen: boolean;
  reconnecting: boolean;
  /** The browser holds the sound until the person touches something. */
  mute: boolean;
  /** Written in the chat and not seen yet. */
  unread: number;
  said: string;
  /** Going back in makes sense. */
  again: boolean;
};

const NOTHING: State = {
  phase: "none",
  callId: null,
  name: "",
  call: null,
  seats: [],
  speaker: null,
  mic: false,
  camera: false,
  screen: false,
  reconnecting: false,
  mute: false,
  unread: 0,
  said: "",
  again: false,
};

export const useSession = create<State>(() => NOTHING);
const set = useSession.setState;
const get = useSession.getState;

let room: Room | null = null;
/** Changes when the person enters or leaves: what was under way for the last one stops there. */
let turn = 0;
let order: string[] = [];
let spokeAt: Record<string, number> = {};
let chatSeen = false;
/** The call whose recording they know of: they are not asked again at its door. */
let toldOf: string | null = null;
let sounds: HTMLElement | null = null;
let awake: { release: () => Promise<void> } | null = null;

export const planNow = (): Plan => planFor(Math.max(2, get().seats.length));

// ── What is on screen ────────────────────────────────────────────────────────

const pictureOf = (person: Participant, source: Track.Source): Picture | null => {
  const pub = person.getTrackPublication(source);
  return pub && !pub.isMuted ? { pub, track: pub.track ?? null } : null;
};

const seatOf = (person: Participant): Seat => ({
  id: person.identity,
  name: person.name || person.identity,
  me: person.isLocal,
  speaking: person.isSpeaking,
  mic: person.isMicrophoneEnabled,
  camera: pictureOf(person, Track.Source.Camera),
  screen: pictureOf(person, Track.Source.ScreenShare),
  poor:
    person.connectionQuality === ConnectionQuality.Poor ||
    person.connectionQuality === ConnectionQuality.Lost,
});

function draw(): void {
  if (!room) return;
  const people = new Map<string, Participant>([
    [room.localParticipant.identity, room.localParticipant],
  ]);
  for (const person of room.remoteParticipants.values()) people.set(person.identity, person);
  const speaking = room.activeSpeakers.map((person) => person.identity);
  for (const id of speaking) spokeAt[id] = Date.now();
  order = arrange(order, [...people.keys()], speaking, spokeAt, planFor(people.size).tiles);
  const me = room.localParticipant;
  const last = get().speaker;
  const now = last && speaking.includes(last) ? last : speaking.find((id) => id !== me.identity);
  set({
    speaker: now ?? (last && people.has(last) ? last : null),
    seats: order.map((id) => seatOf(people.get(id)!)),
    mic: me.isMicrophoneEnabled,
    camera: me.isCameraEnabled,
    screen: me.isScreenShareEnabled,
    mute: !room.canPlaybackAudio,
  });
}

let drawing: ReturnType<typeof setTimeout> | null = null;
/** With many people something changes all the time: at most ten times a second. */
function redraw(): void {
  drawing ??= setTimeout(() => {
    drawing = null;
    draw();
  }, 100);
}

const QUALITY = { low: VideoQuality.LOW, medium: VideoQuality.MEDIUM, high: VideoQuality.HIGH };
type Wish = { quality: Plan["grid"] };
const wishes = new Map<RemoteTrackPublication, Set<Wish>>();

/**
 * Ask for a picture while it is on screen, up to a quality; what nobody looks at is not sent. The
 * answer lets go of it.
 */
export function look(pub: TrackPublication, quality: Plan["grid"]): () => void {
  if (pub.isLocal) return () => undefined;
  const remote = pub as RemoteTrackPublication;
  const wish = { quality };
  const mine = wishes.get(remote) ?? new Set<Wish>();
  wishes.set(remote, mine);
  mine.add(wish);
  const apply = () => {
    if (!mine.size) {
      wishes.delete(remote);
      remote.setSubscribed(false);
      return;
    }
    remote.setSubscribed(true);
    remote.setVideoQuality(Math.max(...[...mine].map((item) => QUALITY[item.quality])));
  };
  apply();
  return () => {
    mine.delete(wish);
    // The picture may be moving to another place of the window.
    setTimeout(() => (wishes.get(remote) === mine ? apply() : undefined), 300);
  };
}

// ── Entering and leaving ─────────────────────────────────────────────────────

const DEVICE_SAYS: Record<MediaDeviceFailure, [mic: string, camera: string]> = {
  [MediaDeviceFailure.PermissionDenied]: [
    "El navegador no deja usar el micrófono. Permítelo en el candado de la barra de direcciones.",
    "El navegador no deja usar la cámara. Permítela en el candado de la barra de direcciones.",
  ],
  [MediaDeviceFailure.NotFound]: [
    "No se encontró ningún micrófono.",
    "No se encontró ninguna cámara.",
  ],
  [MediaDeviceFailure.DeviceInUse]: [
    "Otro programa está usando el micrófono.",
    "Otro programa está usando la cámara.",
  ],
  [MediaDeviceFailure.Other]: [
    "No se pudo encender el micrófono.",
    "No se pudo encender la cámara.",
  ],
};

export function deviceProblem(error: unknown, camera: boolean): string {
  const failure = MediaDeviceFailure.getFailure(error) ?? MediaDeviceFailure.Other;
  return t(DEVICE_SAYS[failure][camera ? 1 : 0]);
}

/** Browsers only give the camera and the microphone to pages with HTTPS, or of this computer. */
export const canCapture = () =>
  typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
export const canShare = () =>
  typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getDisplayMedia);

function end(said: string, again = false): void {
  const { callId, name } = get();
  letGo();
  set({ ...NOTHING, phase: "ended", callId, name, said, again });
}

/** Let go of everything of the call, without telling anybody. */
function letGo(): void {
  turn += 1;
  const old = room;
  room = null;
  order = [];
  spokeAt = {};
  wishes.clear();
  if (drawing) clearTimeout(drawing);
  drawing = null;
  sounds?.remove();
  sounds = null;
  void awake?.release().catch(() => undefined);
  awake = null;
  if (old) {
    old.removeAllListeners();
    void old.disconnect();
  }
}

/** The screen of a phone does not turn off during a call. */
async function stayAwake(): Promise<void> {
  const lock = (
    navigator as Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
    }
  ).wakeLock;
  if (!lock || document.visibilityState !== "visible") return;
  const mine = turn;
  const got = await lock.request("screen").catch(() => null);
  if (mine === turn) awake = got;
  else void got?.release().catch(() => undefined);
}

const ENDINGS: Partial<Record<DisconnectReason, string>> = {
  [DisconnectReason.DUPLICATE_IDENTITY]: "Entraste en esta videollamada desde otro sitio.",
  [DisconnectReason.PARTICIPANT_REMOVED]: "Ya no estás en la videollamada.",
  [DisconnectReason.ROOM_DELETED]: "La videollamada terminó.",
  [DisconnectReason.ROOM_CLOSED]: "La videollamada terminó.",
};

function newRoom(people: number): Room {
  const { micId, cameraId, speakerId } = useChoices.getState();
  const next = new Room({
    // The size of each picture on screen says which of the sent ones is asked for.
    adaptiveStream: true,
    // What nobody watches is not even sent.
    dynacast: true,
    audioCaptureDefaults: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      ...(micId ? { deviceId: micId } : {}),
    },
    videoCaptureDefaults: {
      resolution: VideoPresets.h720.resolution,
      ...(cameraId ? { deviceId: cameraId } : {}),
    },
    ...(speakerId ? { audioOutput: { deviceId: speakerId } } : {}),
    publishDefaults: {
      videoCodec: "vp8",
      simulcast: true,
      videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
      dtx: true,
      // Sent twice against losses: too much with many people.
      red: people <= 12,
    },
  });
  const redraws = [
    RoomEvent.ParticipantConnected,
    RoomEvent.ParticipantDisconnected,
    RoomEvent.TrackPublished,
    RoomEvent.TrackUnpublished,
    RoomEvent.TrackSubscribed,
    RoomEvent.TrackUnsubscribed,
    RoomEvent.TrackUnmuted,
    RoomEvent.LocalTrackPublished,
    RoomEvent.LocalTrackUnpublished,
    RoomEvent.ActiveSpeakersChanged,
    RoomEvent.ConnectionQualityChanged,
    RoomEvent.AudioPlaybackStatusChanged,
  ] as const;
  for (const event of redraws) next.on(event, redraw);
  next
    .on(RoomEvent.TrackPublished, hearAll)
    .on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
      if (track.kind === Track.Kind.Audio) sounds?.append(track.attach());
    })
    .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
      if (track.kind === Track.Kind.Audio) for (const element of track.detach()) element.remove();
    })
    .on(RoomEvent.TrackMuted, (pub, person) => {
      if (person.isLocal && pub.source === Track.Source.Microphone && !turning)
        toast(t("Quien dirige la videollamada silenció tu micrófono."));
      redraw();
    })
    .on(RoomEvent.LocalTrackPublished, (pub: LocalTrackPublication) => {
      if (pub.source === Track.Source.Camera || pub.source === Track.Source.Microphone)
        pub.track?.on("ended", redraw);
    })
    .on(RoomEvent.Reconnecting, () => set({ reconnecting: true }))
    .on(RoomEvent.Reconnected, () => {
      set({ reconnecting: false });
      void catchUp();
    })
    .on(RoomEvent.Disconnected, (reason) => {
      if (room !== next) return;
      const said = reason === undefined ? undefined : ENDINGS[reason];
      if (said) end(t(said), reason === DisconnectReason.DUPLICATE_IDENTITY);
      else void comeBack();
    });
  return next;
}

/** Every sound is heard; the pictures are asked for one by one (`look`). */
function hearAll(pub: RemoteTrackPublication): void {
  if (pub.kind === Track.Kind.Audio) pub.setSubscribed(true);
}

/** The connection was lost for good: once more from the beginning, and then the person says. */
async function comeBack(): Promise<void> {
  const { callId, mic, camera } = get();
  letGo();
  if (!callId) return;
  set({ reconnecting: true });
  await enter(callId, { mic, camera }, true);
  if (get().phase === "ended") set({ again: true });
}

const firefox = () => typeof navigator !== "undefined" && /\bFirefox\//.test(navigator.userAgent);

/**
 * Firefox only goes out by the main network of the computer, and hides its address, until the
 * page is using the microphone or the camera: with a VPN or several networks it would not reach
 * the server. So there they are turned on before connecting, both in one question.
 */
async function firstOn(
  next: Room,
  wanted: { mic: boolean; camera: boolean },
): Promise<{ tracks: LocalTrack[]; problems: string[] }> {
  const ask = (audio: boolean, video: boolean) =>
    next.localParticipant.createTracks({ audio, video });
  if (wanted.mic && wanted.camera) {
    const both = await ask(true, true).catch(() => null);
    if (both) return { tracks: both, problems: [] };
  }
  const found: { tracks: LocalTrack[]; problems: string[] } = { tracks: [], problems: [] };
  for (const camera of [false, true]) {
    if (!(camera ? wanted.camera : wanted.mic)) continue;
    try {
      found.tracks.push(...(await ask(!camera, camera)));
    } catch (error) {
      found.problems.push(deviceProblem(error, camera));
    }
  }
  return found;
}

/** Enter a call, leaving the one there was. */
export async function enter(
  callId: string,
  wanted: { mic: boolean; camera: boolean },
  /** They know that it is being recorded, if it is. */
  told = false,
): Promise<void> {
  const before = get();
  if (before.callId === callId && (before.phase === "in" || before.phase === "entering")) return;
  if (before.callId && before.callId !== callId) hangUp();
  else letGo();
  const mine = turn;
  const still = () => mine === turn;
  chatSeen = false;
  if (told) toldOf = callId;
  set({
    ...NOTHING,
    phase: before.phase === "waiting" ? "waiting" : "entering",
    callId,
    name: before.callId === callId ? before.name : "",
    ...wanted,
  });
  const answer = await callEnter({
    data: { callId, told: toldOf === callId },
  }).catch(() => null);
  if (!still()) return;
  if (!answer?.ok) return end(t(answer?.error ?? "No se pudo completar."), !answer);
  if (answer.recorded) {
    set({ phase: "recorded" });
    return;
  }
  if (answer.waiting) {
    set({ phase: "waiting", name: answer.name });
    return;
  }
  const { call, pass } = answer;
  set({ phase: "entering", call, name: call.name });
  const next = newRoom(call.people.length);
  room = next;
  sounds = document.createElement("div");
  sounds.hidden = true;
  document.body.append(sounds);
  const early = firefox() && canCapture() ? await firstOn(next, wanted) : null;
  const drop = () => early?.tracks.forEach((track) => track.stop());
  if (!still()) return drop();
  try {
    // No other server is asked for the way: the one of the calls is reached directly.
    await next.connect(window.location.origin, pass, {
      autoSubscribe: false,
      rtcConfig: { iceServers: [] },
    });
  } catch (error) {
    drop();
    if (!still()) return;
    console.warn("[calls]", error);
    return end(
      firefox() && !early?.tracks.length
        ? t(
            "No se pudo conectar con el servidor de vídeo. Firefox a veces solo llega con el micrófono o la cámara encendidos: enciende uno y vuelve a entrar.",
          )
        : t("No se pudo conectar con el servidor de vídeo. Puede que tu red no lo permita."),
      true,
    );
  }
  if (!still()) return drop();
  for (const person of next.remoteParticipants.values())
    for (const pub of person.trackPublications.values()) hearAll(pub as RemoteTrackPublication);
  set({ phase: "in", reconnecting: false });
  draw();
  void stayAwake();
  if (call.recording) toast(t("Esta videollamada se está grabando."));
  if (early) {
    for (const said of early.problems) toast(said, "danger");
    for (const track of early.tracks)
      await next.localParticipant.publishTrack(track).catch((error: unknown) => {
        track.stop();
        if (still()) toast(deviceProblem(error, track.kind === Track.Kind.Video), "danger");
      });
    return redraw();
  }
  if (wanted.mic) await turnMic(true);
  if (still() && wanted.camera) await turnCamera(true);
}

export function hangUp(): void {
  const { callId, phase } = get();
  letGo();
  set(NOTHING);
  if (callId && phase !== "ended") void callLeave({ data: { callId } }).catch(() => undefined);
}

onLeaving(hangUp);
useSession.subscribe(({ phase, callId }) => {
  const current = phase === "in" || phase === "entering" ? callId : null;
  if (useCallsLive.getState().current !== current) useCallsLive.setState({ current });
});

/** Forget how the last one ended. */
export const dismiss = () => set(NOTHING);

// ── One's own camera, microphone and screen ──────────────────────────────────

/** While the person turns their microphone on or off themself. */
let turning = false;

export async function turnMic(on: boolean): Promise<void> {
  if (!room) return;
  turning = true;
  try {
    await room.localParticipant.setMicrophoneEnabled(on);
    choose({ mic: on });
  } catch (error) {
    toast(deviceProblem(error, false), "danger");
  }
  turning = false;
  redraw();
}

export async function turnCamera(on: boolean): Promise<void> {
  if (!room) return;
  try {
    await room.localParticipant.setCameraEnabled(on);
    choose({ camera: on });
  } catch (error) {
    toast(deviceProblem(error, true), "danger");
  }
  redraw();
}

export async function shareScreen(on: boolean): Promise<void> {
  if (!room) return;
  try {
    await room.localParticipant.setScreenShareEnabled(
      on,
      {
        audio: true,
        resolution: ScreenSharePresets.h1080fps15.resolution,
        contentHint: "detail",
        selfBrowserSurface: "exclude",
      },
      {
        // One picture for everybody: a smaller copy of a text is not read.
        simulcast: false,
        videoCodec: "vp8",
        screenShareEncoding: {
          maxBitrate: screenKbps(get().seats.length) * 1000,
          maxFramerate: 15,
        },
      },
    );
  } catch (error) {
    // Closing the browser's own question is not a failure.
    if ((error as Error | null)?.name !== "NotAllowedError")
      toast(t("No se pudo compartir la pantalla."), "danger");
  }
  redraw();
}

export async function switchDevice(kind: MediaDeviceKind, id: string): Promise<void> {
  choose(
    kind === "audioinput"
      ? { micId: id }
      : kind === "videoinput"
        ? { cameraId: id }
        : { speakerId: id },
  );
  await room?.switchActiveDevice(kind, id).catch((error: unknown) => {
    toast(deviceProblem(error, kind === "videoinput"), "danger");
  });
}

/** The browser waits for a click to let the sound out. */
export const letSound = () => void room?.startAudio().then(draw);

// ── What goes through Grafito ────────────────────────────────────────────────

/** Tell what failed, if it did. */
export async function did(work: Promise<{ ok: boolean; error?: string }>): Promise<boolean> {
  const answer = await work.catch(() => null);
  if (!answer?.ok) toast(t(answer?.error ?? "No se pudo completar."), "danger");
  return Boolean(answer?.ok);
}

type Deed = "admit" | "refuse" | "mute" | "remove" | "cohost" | "member" | "hand-up" | "hand-down";

export function act(personId: string, what: Deed): Promise<boolean> {
  const { callId } = get();
  return callId ? did(callPerson({ data: { callId, personId, what } })) : Promise.resolve(false);
}

export async function write(text: string): Promise<boolean> {
  const { callId } = get();
  if (!callId) return false;
  const answer = await callSay({ data: { callId, text } }).catch(() => null);
  if (answer?.ok) heard({ do: "say", callId, message: answer.message });
  else toast(t(answer?.error ?? "No se pudo completar."), "danger");
  return Boolean(answer?.ok);
}

/** The chat is on screen, or no longer. */
export function seeChat(seen: boolean): void {
  chatSeen = seen;
  if (seen) set({ unread: 0 });
}

async function catchUp(): Promise<void> {
  const { callId, phase } = get();
  if (!callId || phase !== "in") return;
  const answer = await callState({ data: { callId } }).catch(() => null);
  if (answer?.ok && get().callId === callId) set({ call: answer.call });
}

export const STOPPED: Record<string, string> = {
  space: "La grabación se detuvo: no queda espacio. Lo grabado se guarda.",
  broken: "La grabación se detuvo antes de tiempo. Lo grabado se guarda.",
};

function heard(event: CallEvent): void {
  const { call, callId, phase } = get();
  if (!("callId" in event) || event.callId !== callId) return;
  const me = useChatLive.getState().me;
  if (event.do === "ended" && phase !== "ended") return end(t("La videollamada terminó."));
  if (event.do === "answer" && phase === "waiting") {
    const { mic, camera } = useChoices.getState();
    if (event.admitted) void enter(event.callId, { mic, camera });
    else end(t("No te dejaron entrar en la videollamada."), true);
    return;
  }
  if (!call) return;
  if (event.do === "person") {
    const { person } = event;
    const before = call.people.find((item) => item.id === person.id);
    if (person.state === "asking" && before?.state !== "asking")
      toast(t("{0} quiere entrar", { 0: person.name }));
    if (person.hand && !before?.hand && person.id !== me)
      toast(t("{0} levantó la mano", { 0: person.name }));
    if (person.id === me && person.role !== call.me && runsCall(person.role))
      toast(t("Ahora también diriges la videollamada."));
    if (person.state === "declined") toast(t("{0} no puede unirse", { 0: person.name }));
    set({
      call: {
        ...call,
        me: person.id === me ? person.role : call.me,
        people: withPerson(call.people, person),
      },
    });
    // Whoever starts to run it does not know yet who is at the door.
    if (person.id === me && person.role !== call.me) void catchUp();
  } else if (event.do === "say") {
    if (call.messages.some((item) => item.id === event.message.id)) return;
    const messages = [...call.messages, event.message];
    set((state) => ({
      call: { ...call, messages },
      unread: chatSeen || event.message.authorId === me ? state.unread : state.unread + 1,
    }));
  } else if (event.do === "recording") {
    if (event.recording && !call.recording)
      toast(t("{0} empezó a grabar", { 0: event.recording.by }));
    else if (event.stopped) toast(t(STOPPED[event.stopped] ?? STOPPED.broken!), "danger");
    else if (!event.recording && call.recording) toast(t("La grabación terminó."));
    set({ call: { ...call, recording: event.recording } });
  }
}

onChatEvent((event) => {
  if (event.type === "call") heard(event.call);
  else if (event.type === "hello") {
    const { phase, callId } = get();
    // The answer at the door may have been said while nothing was heard.
    if (phase === "waiting" && callId) void enter(callId, useChoices.getState());
    else void catchUp();
  }
});

if (typeof document !== "undefined")
  document.addEventListener("visibilitychange", () => {
    // The system takes it away when the page is hidden.
    if (get().phase === "in" && document.visibilityState === "visible") void stayAwake();
  });
