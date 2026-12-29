import { Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";

/** Links asked for in a row before saying that it cannot be loaded. */
const TRIES = 2;

type Trouble = "format" | "lost";

/**
 * Plays a video or a sound with the browser's own controls. What it cannot play is said, with the
 * way to save it. Links expire: with `onRenew` another `url` is asked for and it goes on where it
 * was, and one that merely changed does not cut what is being played.
 */
export function MediaPlayer({
  kind,
  url,
  name,
  downloadUrl,
  onRenew,
  onFail,
  autoPlay = false,
  className = "",
}: {
  kind: "video" | "audio";
  url: string;
  name: string;
  /** Null for who may not take it away. */
  downloadUrl?: string | null;
  onRenew?: () => void;
  onFail?: () => void;
  autoPlay?: boolean;
  className?: string;
}) {
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [source, setSource] = useState(url);
  const [round, setRound] = useState(0);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [blind, setBlind] = useState(false);
  const wanted = useRef(false);
  const tries = useRef(0);
  const resume = useRef<{ at: number; playing: boolean } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    const element = media.current;
    const started = element && (element.currentTime > 0 || !element.paused);
    if (started && !wanted.current) return;
    wanted.current = false;
    setTrouble(null);
    setSource(url);
  }, [url]);

  const again = () => {
    wanted.current = true;
    if (onRenew) onRenew();
    else {
      setTrouble(null);
      setRound((value) => value + 1);
    }
  };
  const failed = async () => {
    const element = media.current;
    const code = element?.error?.code;
    if (!element || !code) return;
    if (element.currentTime > 0)
      resume.current = { at: element.currentTime, playing: !element.paused };
    // The same error is given for a link that expired and for what the browser cannot play.
    const answers =
      code === MediaError.MEDIA_ERR_DECODE ||
      source.startsWith("data:") ||
      (await fetch(source, { headers: { Range: "bytes=0-0" } })
        .then((response) => {
          void response.body?.cancel();
          return response.ok;
        })
        .catch(() => false));
    if (!alive.current) return;
    if (answers && code !== MediaError.MEDIA_ERR_NETWORK) {
      setTrouble("format");
      onFail?.();
      return;
    }
    setTrouble("lost");
    if (tries.current < TRIES) {
      tries.current += 1;
      again();
    } else onFail?.();
  };
  const loaded = () => {
    const element = media.current;
    if (!element) return;
    // Its sound can be played and its picture cannot.
    setBlind(kind === "video" && element.videoWidth === 0);
    const from = resume.current;
    resume.current = null;
    if (!from) return;
    element.currentTime = from.at;
    if (from.playing) void element.play().catch(() => {});
    // Also against autoPlay: it was paused.
    else element.pause();
  };

  if (trouble)
    return (
      <div
        role="alert"
        data-ui="media-trouble"
        data-trouble={trouble}
        className="mx-auto flex max-w-md flex-col items-center gap-3 p-4 text-center text-sm text-muted"
      >
        <p>
          {trouble === "lost"
            ? t("No se pudo cargar. Puede que se haya cortado la conexión.")
            : downloadUrl
              ? t(
                  "Este navegador no puede reproducir este formato. Descárgalo para abrirlo con otro programa.",
                )
              : t("Este navegador no puede reproducir este formato.")}
        </p>
        <span className="flex flex-wrap justify-center gap-2">
          {trouble === "lost" ? (
            <button
              type="button"
              onClick={() => {
                tries.current = 0;
                again();
              }}
              className="inline-flex h-10 items-center rounded-md border border-line px-3 text-fg hover:bg-elevated"
            >
              {t("Reintentar")}
            </button>
          ) : null}
          {downloadUrl ? (
            <a
              href={downloadUrl}
              download={name}
              className="inline-flex h-10 items-center gap-2 rounded-md border border-line px-3 text-fg hover:bg-elevated"
            >
              <Download aria-hidden="true" className="size-4" />
              {t("Descargar")}
            </a>
          ) : null}
        </span>
      </div>
    );
  const common = {
    ref: media,
    src: source,
    controls: true,
    autoPlay,
    preload: "metadata",
    "aria-label": name,
    onError: () => void failed(),
    onLoadedMetadata: loaded,
    onPlaying: () => (tries.current = 0),
  } as const;
  if (kind === "audio") return <audio key={round} {...common} className={className} />;
  return (
    <>
      <video key={round} {...common} playsInline className={className} />
      {blind ? (
        <p role="status" className="p-2 text-center text-sm text-muted">
          {t("Solo se oye: este navegador no puede mostrar su imagen.")}
        </p>
      ) : null}
    </>
  );
}
