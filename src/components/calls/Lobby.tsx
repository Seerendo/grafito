import { ArrowLeft, Link2, Mic, MicOff, Plus, Video, VideoOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { choose, useChoices } from "@/app/calls/choices";
import { canCapture, deviceProblem, enter } from "@/app/calls/session";
import { intl, t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { useWindowRefresh } from "@/app/window-context";
import { callInLink, MAX_CALL_NAME } from "@/domain/calls";
import { callsList, callStart } from "@/server/calls.functions";
import type { ListedCall } from "@/server/calls";
import { Devices } from "./Devices";

export const PRIMARY =
  "flex h-11 items-center justify-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50";
export const PLAIN =
  "flex h-11 items-center justify-center gap-2 rounded-md border border-line px-4 text-sm text-fg hover:bg-elevated disabled:opacity-50";

/** How often it is looked at which calls there are, while the window shows them. */
const LOOK_MS = 20_000;

/** Start one, enter one, and those of lately. */
export function Lobby({ onPick }: { onPick: (callId: string) => void }) {
  const [calls, setCalls] = useState<ListedCall[] | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const answer = await callsList().catch(() => null);
    if (answer?.ok) setCalls(answer.calls);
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
  const field = "h-11 min-w-0 flex-1 rounded-md border border-line bg-inset px-3 text-sm text-fg";
  return (
    <div data-ui="calls-lobby" className="min-h-0 flex-1 overflow-y-auto p-4">
      <div className="mx-auto grid max-w-2xl gap-6">
        <form onSubmit={(event) => void start(event)} className="flex flex-wrap gap-2">
          <input
            value={name}
            maxLength={MAX_CALL_NAME}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("Nombre (opcional)")}
            aria-label={t("Nombre de la videollamada")}
            className={field}
          />
          <button type="submit" disabled={busy} className={PRIMARY}>
            <Plus className="size-4" />
            {t("Nueva videollamada")}
          </button>
        </form>
        <form onSubmit={follow} className="flex flex-wrap gap-2">
          <input
            value={link}
            onChange={(event) => setLink(event.target.value)}
            placeholder={t("Pega el enlace de una videollamada")}
            aria-label={t("Enlace de una videollamada")}
            className={field}
          />
          <button type="submit" disabled={!link.trim()} className={PLAIN}>
            <Link2 className="size-4" />
            {t("Unirse")}
          </button>
        </form>
        {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
        <section>
          <h2 className="mb-2 text-sm font-semibold text-muted">{t("En curso")}</h2>
          {!calls ? (
            error ? null : (
              <p className="text-sm text-faint">{t("Cargando…")}</p>
            )
          ) : going.length ? (
            <ul className="grid gap-2">
              {going.map((call) => (
                <li
                  key={call.id}
                  className="flex items-center gap-3 rounded-lg border border-line bg-surface p-3"
                >
                  <Video className="size-5 shrink-0 text-accent" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{call.name}</p>
                    <p className="text-xs text-faint">
                      {call.people === 1
                        ? t("1 persona dentro")
                        : t("{0} personas dentro", { 0: call.people })}
                    </p>
                  </div>
                  <button type="button" onClick={() => onPick(call.id)} className={PLAIN}>
                    {t("Unirse")}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-faint">{t("Ahora no hay ninguna.")}</p>
          )}
        </section>
        {over.length ? (
          <section>
            <h2 className="mb-2 text-sm font-semibold text-muted">{t("Recientes")}</h2>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {over.map((call) => (
                <li key={call.id} className="flex items-baseline gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{call.name}</span>
                  <span className="shrink-0 text-xs text-faint">
                    {new Date(call.createdAt).toLocaleString(intl(), {
                      dateStyle: "short",
                      timeStyle: "short",
                    })}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}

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

/** A look in the mirror before entering. */
export function Before({ callId, onBack }: { callId: string; onBack: () => void }) {
  const { mic, camera, cameraId } = useChoices();
  const { video, problem, seen } = usePreview(camera, cameraId);
  const able = canCapture();
  const shows = camera && !problem && able;
  const toggle = "grid size-12 place-items-center rounded-full border border-line";
  return (
    <div data-ui="call-before" className="min-h-0 flex-1 overflow-y-auto p-4">
      <div className="mx-auto grid max-w-xl gap-4">
        <button
          type="button"
          onClick={onBack}
          className="flex h-9 items-center gap-2 justify-self-start rounded-md px-2 text-sm text-muted hover:bg-elevated hover:text-fg"
        >
          <ArrowLeft className="size-4" />
          {t("Videollamadas")}
        </button>
        <div className="relative aspect-video overflow-hidden rounded-xl bg-elevated">
          <video
            ref={video}
            autoPlay
            playsInline
            muted
            aria-label={t("Tu cámara")}
            className={`size-full -scale-x-100 object-cover ${shows ? "" : "hidden"}`}
          />
          {shows ? null : (
            <p className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-muted">
              {problem || t("Tu cámara está apagada.")}
            </p>
          )}
        </div>
        {able ? null : (
          <p role="alert" className="text-sm text-danger">
            {t(
              "El navegador solo da la cámara y el micrófono a páginas con HTTPS. Puedes entrar a ver y escuchar.",
            )}
          </p>
        )}
        <div className="flex items-center justify-center gap-3">
          <button
            type="button"
            aria-pressed={mic}
            aria-label={t("Micrófono")}
            title={
              mic ? t("Entrar con el micrófono apagado") : t("Entrar con el micrófono encendido")
            }
            onClick={() => choose({ mic: !mic })}
            className={`${toggle} ${mic ? "" : "bg-danger/20 text-danger"}`}
          >
            {mic ? <Mic className="size-5" /> : <MicOff className="size-5" />}
          </button>
          <button
            type="button"
            aria-pressed={camera}
            aria-label={t("Cámara")}
            title={camera ? t("Entrar con la cámara apagada") : t("Entrar con la cámara encendida")}
            onClick={() => choose({ camera: !camera })}
            className={`${toggle} ${camera ? "" : "bg-danger/20 text-danger"}`}
          >
            {camera ? <Video className="size-5" /> : <VideoOff className="size-5" />}
          </button>
        </div>
        <button
          type="button"
          autoFocus
          onClick={() => void enter(callId, { mic: mic && able, camera: shows })}
          className={PRIMARY}
        >
          {t("Entrar ahora")}
        </button>
        <Devices asked={seen} />
      </div>
    </div>
  );
}
