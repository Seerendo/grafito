import { ArrowLeft, Link2, Mic, MicOff, Video, VideoOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { choose, useChoices } from "@/app/calls/choices";
import { useCallsLive } from "@/app/calls/live";
import { usePlans } from "@/app/calls/plans";
import { reaches } from "@/app/calls/reach";
import { canCapture, deviceProblem, enter } from "@/app/calls/session";
import { intl, t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { useWindowRefresh } from "@/app/window-context";
import { callInLink, clock, MAX_CALL_NAME } from "@/domain/calls";
import { callBefore, callsList, callStart } from "@/server/calls.functions";
import type { ListedCall } from "@/server/calls";
import { Devices } from "./Devices";
import { PLAIN, PRIMARY } from "./look";
import { PlanButton, PlanRows } from "./Plans";

/** How often it is looked at which calls there are, while the window shows them. */
const LOOK_MS = 20_000;

const FIELD = "h-11 w-full min-w-0 rounded-md border border-line bg-inset px-3 text-sm text-fg";

/** Start one, enter one, and those of lately. */
export function Lobby({ onPick }: { onPick: (callId: string) => void }) {
  const [calls, setCalls] = useState<ListedCall[] | null>(null);
  /** Of another instance: they call from a conversation. Null until it is known. */
  const [guest, setGuest] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const planned = usePlans({});
  const load = useCallback(async () => {
    const answer = await callsList().catch(() => null);
    if (answer?.ok) {
      setCalls(answer.calls);
      setGuest(answer.guest);
    } else setGuest((before) => before ?? false);
    setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, LOOK_MS);
    return () => clearInterval(timer);
  }, [load]);
  useWindowRefresh(() => void load());

  const start = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const answer = await callStart({ data: { name } }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onPick(answer.id);
    else toast(answer?.error ?? "No se pudo completar.", "danger");
  };
  const follow = (event: FormEvent) => {
    event.preventDefault();
    const id = callInLink(link);
    if (id) onPick(id);
    else toast(t("Ese enlace no es de una videollamada."), "danger");
  };
  const going = calls?.filter((call) => call.endedAt === null) ?? [];
  const over = calls?.filter((call) => call.endedAt !== null) ?? [];
  return (
    <div
      data-ui="calls-lobby"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto @3xl:flex-row @3xl:overflow-hidden"
    >
      <aside className="grid shrink-0 content-start gap-6 border-line bg-surface p-5 @3xl:w-88 @3xl:overflow-y-auto @3xl:border-r">
        {guest !== false ? null : (
          <form onSubmit={(event) => void start(event)} className="grid gap-3">
            <h2 className="text-base font-semibold">{t("Empezar una")}</h2>
            <input
              value={name}
              maxLength={MAX_CALL_NAME}
              onChange={(event) => setName(event.target.value)}
              placeholder={t("Nombre (opcional)")}
              aria-label={t("Nombre de la videollamada")}
              className={FIELD}
            />
            <button type="submit" disabled={busy} className={PRIMARY}>
              <Video className="size-4" />
              {t("Nueva videollamada")}
            </button>
          </form>
        )}
        {guest === false ? <PlanButton /> : null}
        <form
          onSubmit={follow}
          className={`grid gap-3 ${guest === false ? "border-t border-line pt-6" : ""}`}
        >
          <h2 className="text-base font-semibold">{t("Entrar con un enlace")}</h2>
          <input
            value={link}
            onChange={(event) => setLink(event.target.value)}
            placeholder={t("Pega el enlace de una videollamada")}
            aria-label={t("Enlace de una videollamada")}
            className={FIELD}
          />
          <button type="submit" disabled={!link.trim()} className={PLAIN}>
            <Link2 className="size-4" />
            {t("Unirse")}
          </button>
        </form>
      </aside>
      <div className="grid min-w-0 flex-1 content-start gap-8 p-5 @3xl:overflow-y-auto @3xl:p-6">
        {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
        <section>
          <h2 className="mb-3 text-base font-semibold">{t("En curso")}</h2>
          {!calls ? (
            error ? null : (
              <p className="text-sm text-muted">{t("Cargando…")}</p>
            )
          ) : going.length ? (
            <ul className="grid gap-3 @5xl:grid-cols-2">
              {going.map((call) => (
                <li
                  key={call.id}
                  className="flex items-center gap-3 rounded-xl border border-line bg-surface p-4"
                >
                  <span className="grid size-11 shrink-0 place-items-center rounded-full bg-accent/20 text-accent">
                    <Video className="size-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{call.name}</p>
                    <p className="text-sm text-muted">{inIt(call.people)}</p>
                  </div>
                  <button type="button" onClick={() => onPick(call.id)} className={PRIMARY}>
                    {t("Unirse")}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="rounded-xl border border-dashed border-line p-6 text-sm text-muted">
              {t(
                "Ahora no hay ninguna. También puedes llamar desde el chat, con la cámara de cada conversación.",
              )}
            </p>
          )}
        </section>
        {planned.plans?.length ? (
          <section data-ui="calls-planned">
            <h2 className="mb-3 text-base font-semibold">{t("Agendadas")}</h2>
            <PlanRows plans={planned.plans} />
          </section>
        ) : null}
        {over.length ? (
          <section>
            <h2 className="mb-3 text-base font-semibold">{t("Recientes")}</h2>
            <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
              {over.map((call) => (
                <li key={call.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                  <Video className="size-4 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1 truncate">{call.name}</span>
                  <span className="hidden shrink-0 text-muted tabular-nums @xl:inline">
                    {clock((call.endedAt ?? call.createdAt) - call.createdAt)}
                  </span>
                  <time className="shrink-0 text-right text-muted @xl:w-36">
                    {new Date(call.createdAt).toLocaleString(intl(), {
                      dateStyle: "short",
                      timeStyle: "short",
                    })}
                  </time>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}

const inIt = (people: number) =>
  people === 1 ? t("1 persona dentro") : t("{0} personas dentro", { 0: people });

/** What the camera sees, before anybody else does; and why it does not, when that is so. */
function usePreview(on: boolean, deviceId: string | undefined) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState("");
  const [seen, setSeen] = useState(0);
  useEffect(() => {
    setProblem("");
    if (!on || !canCapture()) return;
    let stream: MediaStream | null = null;
    let alive = true;
    const stop = () => stream?.getTracks().forEach((track) => track.stop());
    navigator.mediaDevices
      .getUserMedia({ video: deviceId ? { deviceId } : true })
      .then((got) => {
        stream = got;
        if (!alive) return stop();
        if (video.current) video.current.srcObject = got;
        setSeen((count) => count + 1);
      })
      .catch((error: unknown) => alive && setProblem(deviceProblem(error, true)));
    return () => {
      alive = false;
      stop();
    };
  }, [on, deviceId]);
  return { video, problem, seen };
}

/** Said before entering. Whoever comes from another instance also learns where it stays. */
export function Recorded({ guest }: { guest: boolean }) {
  return (
    <p role="status" data-ui="call-recorded-note" className="max-w-md text-sm">
      <span className="font-semibold">{t("Esta videollamada se está grabando.")}</span>{" "}
      {guest ? t("La grabación se queda en esta instancia, no en la tuya.") : null}
    </p>
  );
}

/** A look in the mirror before entering. */
export function Before({ callId, onBack }: { callId: string; onBack: () => void }) {
  const { mic, camera, cameraId } = useChoices();
  const { video, problem, seen } = usePreview(camera, cameraId);
  const able = canCapture();
  const shows = camera && !problem && able;
  const toggle = "grid size-12 place-items-center rounded-full text-white";
  const [known, setKnown] = useState<ListedCall | null>(null);
  const [recorded, setRecorded] = useState(false);
  const [guest, setGuest] = useState(false);
  /** The network of whoever comes from another instance does not reach the media ports. */
  const [far, setFar] = useState(false);
  useEffect(() => {
    const asking = new AbortController();
    useCallsLive.setState({ looking: callId });
    void callBefore({ data: { callId } })
      .then(async (answer) => {
        if (!answer.ok || asking.signal.aborted) return;
        setKnown(answer.call);
        setRecorded(answer.recorded);
        setGuest(answer.guest);
        if (answer.guest && (await reaches(asking.signal)) === false) setFar(true);
      })
      .catch(() => undefined);
    return () => {
      asking.abort();
      useCallsLive.setState({ looking: null });
    };
  }, [callId]);
  return (
    <div
      data-ui="call-before"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 @3xl:p-6"
    >
      <button
        type="button"
        onClick={onBack}
        className="flex h-9 shrink-0 items-center gap-2 self-start rounded-md px-2 text-sm text-muted hover:bg-elevated hover:text-fg"
      >
        <ArrowLeft className="size-4" />
        {t("Videollamadas")}
      </button>
      <div className="mt-3 grid flex-1 content-start gap-6 @3xl:grid-cols-[minmax(0,1fr)_20rem] @3xl:content-center @5xl:grid-cols-[minmax(0,1fr)_24rem] @5xl:gap-10">
        <div className="relative aspect-video max-h-[70vh] w-full overflow-hidden rounded-xl bg-elevated">
          <video
            ref={video}
            autoPlay
            playsInline
            muted
            aria-label={t("Tu cámara")}
            className={`size-full -scale-x-100 object-cover ${shows ? "" : "hidden"}`}
          />
          {shows ? null : (
            <p className="absolute inset-0 grid place-items-center p-6 pb-20 text-center text-sm text-muted">
              {problem || t("Tu cámara está apagada.")}
            </p>
          )}
          <div className="absolute inset-x-0 bottom-4 flex justify-center gap-3">
            <button
              type="button"
              aria-pressed={mic}
              aria-label={t("Micrófono")}
              title={
                mic ? t("Entrar con el micrófono apagado") : t("Entrar con el micrófono encendido")
              }
              onClick={() => choose({ mic: !mic })}
              className={`${toggle} ${mic ? "bg-black/60" : "bg-danger"}`}
            >
              {mic ? <Mic className="size-5" /> : <MicOff className="size-5" />}
            </button>
            <button
              type="button"
              aria-pressed={camera}
              aria-label={t("Cámara")}
              title={
                camera ? t("Entrar con la cámara apagada") : t("Entrar con la cámara encendida")
              }
              onClick={() => choose({ camera: !camera })}
              className={`${toggle} ${camera ? "bg-black/60" : "bg-danger"}`}
            >
              {camera ? <Video className="size-5" /> : <VideoOff className="size-5" />}
            </button>
          </div>
        </div>
        <div className="grid content-center gap-5">
          <div>
            <h2 className="text-2xl font-semibold break-words">
              {known?.name ?? t("Videollamada")}
            </h2>
            {known ? (
              <p className="mt-1 text-sm text-muted">
                {known.people ? inIt(known.people) : t("Todavía no hay nadie dentro.")}
              </p>
            ) : null}
          </div>
          {able ? null : (
            <p role="alert" className="text-sm text-danger">
              {t(
                "El navegador solo da la cámara y el micrófono a páginas con HTTPS. Puedes entrar a ver y escuchar.",
              )}
            </p>
          )}
          {recorded ? <Recorded guest={guest} /> : null}
          {far ? (
            <p role="alert" data-ui="call-far" className="text-sm text-danger">
              {t(
                "Tu red no llega al vídeo de esta instancia. Puede que haga falta su red o su VPN: pregunta a quien la administra.",
              )}
            </p>
          ) : null}
          <button
            type="button"
            autoFocus
            onClick={() => void enter(callId, { mic: mic && able, camera: shows }, recorded)}
            className={PRIMARY}
          >
            {t("Entrar ahora")}
          </button>
          <Devices asked={seen} />
        </div>
      </div>
    </div>
  );
}
