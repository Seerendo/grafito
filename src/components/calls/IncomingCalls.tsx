import { ExternalLink, Phone, PhoneOff, Video } from "lucide-react";
import { useEffect } from "react";
import { useCallsAvailable } from "@/app/calls/available";
import { decline, openCalls, startCalls, useCallsLive } from "@/app/calls/live";
import { sounds } from "@/app/chat/live";
import { t } from "@/app/i18n";
import { answerThere, declineThere, saysRing, useElsewhere } from "@/app/news-elsewhere";

/** Two short tones every three seconds, until the answer. */
function ringing(): () => void {
  if (typeof AudioContext === "undefined") return () => undefined;
  let context: AudioContext;
  try {
    context = new AudioContext();
  } catch {
    return () => undefined;
  }
  const play = () => {
    // A page nobody has touched yet may not sound: it would all come out at once later.
    if (context.state !== "running" || !sounds()) return;
    for (const [at, pitch] of [
      [0, 660],
      [0.35, 880],
    ] as const) {
      const start = context.currentTime + at;
      const tone = context.createOscillator();
      const volume = context.createGain();
      tone.frequency.value = pitch;
      volume.gain.setValueAtTime(0, start);
      volume.gain.linearRampToValueAtTime(0.12, start + 0.03);
      volume.gain.linearRampToValueAtTime(0, start + 0.3);
      tone.connect(volume).connect(context.destination);
      tone.start(start);
      tone.stop(start + 0.32);
    }
  };
  void context.resume().then(play, () => undefined);
  const timer = setInterval(play, 3000);
  return () => {
    clearInterval(timer);
    void context.close().catch(() => undefined);
  };
}

/** Who is calling, in the corner of the desktop. It also listens for the calls. */
export function IncomingCalls() {
  const available = useCallsAvailable();
  const ringingHere = useCallsLive((state) => state.ringing);
  const looking = useCallsLive((state) => state.looking);
  const calls = ringingHere.filter((one) => one.call.id !== looking);
  /** At other instances: they are answered there. */
  const there = useElsewhere((state) => state.ringing);
  const current = useCallsLive((state) => state.current);
  useEffect(() => {
    if (available) return startCalls();
  }, [available]);
  const rings = calls.length + there.length > 0 && !current;
  useEffect(() => {
    if (rings) return ringing();
  }, [rings]);
  if (!calls.length && !there.length) return null;
  const button = "flex h-10 flex-1 items-center justify-center gap-2 rounded-md px-2 font-medium";
  return (
    <div className="flex flex-col gap-2">
      {calls.map(({ call, from }) => (
        <section
          key={call.id}
          role="alertdialog"
          data-ui="call-ringing"
          aria-label={t("{0} te llama", { 0: from })}
          className="rounded-xl border border-accent bg-surface p-3 text-sm shadow-2xl"
        >
          <p className="flex items-center gap-3">
            <Video className="size-5 shrink-0 text-accent" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{t("{0} te llama", { 0: from })}</span>
              <span className="block truncate text-muted">{call.name}</span>
            </span>
          </p>
          {current ? (
            <p className="mt-2 text-xs text-muted">
              {t("Al contestar sales de la videollamada en la que estás.")}
            </p>
          ) : null}
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => decline(call.id)}
              aria-label={t("Rechazar")}
              title={t("Rechazar")}
              className="grid size-10 shrink-0 place-items-center rounded-md bg-danger text-white"
            >
              <PhoneOff className="size-4" />
            </button>
            <button
              type="button"
              onClick={() => openCalls(call.id, { mic: true, camera: false })}
              className={`${button} border border-line hover:bg-elevated`}
            >
              <Phone className="size-4" />
              {t("Solo voz")}
            </button>
            <button
              type="button"
              onClick={() => openCalls(call.id, { mic: true, camera: true })}
              className={`${button} bg-accent text-accent-fg`}
            >
              <Video className="size-4" />
              {t("Contestar")}
            </button>
          </div>
        </section>
      ))}
      {there.map((one) => (
        <section
          key={`${one.place.id}:${one.ring.id}`}
          role="alertdialog"
          data-ui="call-ringing-there"
          aria-label={saysRing(one)}
          className="rounded-xl border border-accent bg-surface p-3 text-sm shadow-2xl"
        >
          <p className="flex items-center gap-3">
            <Video className="size-5 shrink-0 text-accent" />
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 font-semibold break-words">{saysRing(one)}</span>
              <span className="block truncate text-muted">{one.ring.name}</span>
            </span>
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => declineThere(one)}
              aria-label={t("Rechazar")}
              title={t("Rechazar")}
              className="grid size-10 shrink-0 place-items-center rounded-md bg-danger text-white"
            >
              <PhoneOff className="size-4" />
            </button>
            <button
              type="button"
              onClick={() => answerThere(one)}
              className={`${button} min-w-0 bg-accent text-accent-fg`}
            >
              <ExternalLink className="size-4 shrink-0" />
              <span className="truncate">{t("Contestar en {0}", { 0: one.place.name })}</span>
            </button>
          </div>
        </section>
      ))}
    </div>
  );
}
