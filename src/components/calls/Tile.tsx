import { Hand, MicOff, Pin, WifiLow } from "lucide-react";
import { useEffect, useRef } from "react";
import { look, type Picture, type Seat } from "@/app/calls/session";
import { t } from "@/app/i18n";
import { Avatar } from "@/components/chat/Avatar";
import type { Plan } from "@/domain/calls";

/** A camera or a screen. It is asked for while it is drawn here, and no longer than that. */
export function Video({
  picture,
  quality,
  mirror = false,
  whole = false,
  label,
}: {
  picture: Picture;
  quality: Plan["grid"];
  /** One's own camera, as in a mirror. */
  mirror?: boolean;
  /** Nothing cut at the edges: a screen. */
  whole?: boolean;
  label: string;
}) {
  const { pub, track } = picture;
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => look(pub, quality), [pub, quality]);
  useEffect(() => {
    const element = video.current;
    if (!element || !track) return;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [track]);
  return (
    <video
      ref={video}
      autoPlay
      playsInline
      muted
      aria-label={label}
      className={`absolute inset-0 size-full ${whole ? "object-contain" : "object-cover"} ${mirror ? "-scale-x-100" : ""}`}
    />
  );
}

/** A person: their camera, or their initials while it is off. */
export function Tile({
  seat,
  quality,
  hand,
  pinned,
  small = false,
  onPin,
}: {
  seat: Seat;
  quality: Plan["grid"];
  hand: boolean;
  pinned: boolean;
  /** Beside a large one. */
  small?: boolean;
  onPin: () => void;
}) {
  const name = seat.me ? t("Tú") : seat.name;
  return (
    <div
      data-ui="call-tile"
      data-person={seat.id}
      data-speaking={seat.speaking}
      className={`group/tile relative size-full overflow-hidden rounded-xl bg-elevated ring-2 ${seat.speaking ? "ring-accent" : "ring-transparent"}`}
    >
      {seat.camera ? (
        <Video
          picture={seat.camera}
          quality={quality}
          mirror={seat.me}
          label={t("Cámara de {0}", { 0: seat.name })}
        />
      ) : (
        <div className="grid size-full place-items-center">
          <Avatar
            id={seat.id}
            name={seat.name}
            className={`rounded-full! ${small ? "size-11 text-sm" : "size-24 text-3xl"}`}
          />
        </div>
      )}
      <div
        className={`absolute flex items-center gap-1.5 rounded-md bg-black/60 text-white ${small ? "bottom-1 left-1 max-w-[calc(100%-0.5rem)] px-1.5 py-0.5 text-[11px]" : "bottom-2 left-2 max-w-[calc(100%-1rem)] px-2.5 py-1 text-sm"}`}
      >
        {seat.mic ? null : (
          <MicOff aria-label={t("Micrófono apagado")} className="size-3.5 shrink-0" />
        )}
        {seat.poor ? (
          <WifiLow aria-label={t("Mala conexión")} className="size-3.5 shrink-0" />
        ) : null}
        <span className="truncate">{name}</span>
      </div>
      {hand ? (
        <span
          role="img"
          aria-label={t("Mano levantada")}
          className="absolute top-1.5 left-1.5 grid size-7 place-items-center rounded-full bg-accent text-accent-fg"
        >
          <Hand className="size-4" />
        </span>
      ) : null}
      <button
        type="button"
        aria-pressed={pinned}
        aria-label={pinned ? t("Dejar de fijar a {0}", { 0: name }) : t("Fijar a {0}", { 0: name })}
        title={pinned ? t("Dejar de fijar") : t("Fijar")}
        onClick={onPin}
        className={`absolute top-1.5 right-1.5 grid size-8 place-items-center rounded-md bg-black/60 text-white focus-visible:opacity-100 ${pinned ? "" : "opacity-0 group-hover/tile:opacity-100 pointer-coarse:opacity-70"}`}
      >
        <Pin className="size-4" />
      </button>
    </div>
  );
}
