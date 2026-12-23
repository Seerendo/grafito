import {
  CircleDot,
  Hand,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  PhoneOff,
  Settings2,
  Square,
  Users,
  Video,
  VideoOff,
  Volume2,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  act,
  canCapture,
  canShare,
  did,
  hangUp,
  letSound,
  shareScreen,
  turnCamera,
  turnMic,
  useSession,
} from "@/app/calls/session";
import { useChatLive } from "@/app/chat/live";
import { t } from "@/app/i18n";
import { usePermissions } from "@/app/permissions";
import { useWindowInfo } from "@/app/window-context";
import { Count } from "@/components/notices/Bell";
import { Modal } from "@/components/ui/Modal";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { clock, runsCall, type Call } from "@/domain/calls";
import { PERMISSION } from "@/domain/permissions";
import { callEnd, callStopRecord } from "@/server/calls.functions";
import { Devices } from "./Devices";
import { RecordDialog } from "./Record";
import { CallChat, Panel, People } from "./Side";
import { Stage } from "./Stage";

function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="tabular-nums">{clock(now - since)}</span>;
}

/** A button of the bar. */
function Tool({
  icon: Icon,
  label,
  hint,
  on,
  off = false,
  danger = false,
  count = 0,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  /** What a click does, with its key. */
  hint: string;
  /** Pressed, for the ones that stay so. */
  on?: boolean;
  /** Painted as something turned off that others miss. */
  off?: boolean;
  danger?: boolean;
  count?: number;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      aria-label={count ? `${label} (${count})` : label}
      aria-pressed={on}
      title={hint}
      onClick={onClick}
      className={`relative grid h-11 min-w-11 shrink-0 place-items-center rounded-full px-3 ${
        danger
          ? "bg-danger px-5 text-white"
          : off
            ? "bg-danger/20 text-danger"
            : on
              ? "bg-accent text-accent-fg"
              : "bg-elevated text-fg hover:bg-line"
      }`}
    >
      <Icon className="size-5" />
      <Count value={count} className="-top-1 -right-1" />
    </button>
  );
}

/** The call itself: the people, the bar under them, and the panel beside. */
export function CallRoom({ call }: { call: Call }) {
  const { mic, camera, screen, reconnecting, mute, unread, seats } = useSession();
  const me = useChatLive((state) => state.me);
  const can = usePermissions();
  const { focused } = useWindowInfo();
  const [panel, setPanel] = useState<"people" | "chat" | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"devices" | "record" | null>(null);
  const menu = useContextMenu();
  const runs = runsCall(call.me);
  const hand = call.people.some((person) => person.id === me && person.hand);
  const asking = runs ? call.people.filter((person) => person.state === "asking").length : 0;
  const { recording } = call;
  const flipHand = () => void act(me, hand ? "hand-down" : "hand-up");
  const show = (which: "people" | "chat") => setPanel(panel === which ? null : which);

  useEffect(() => {
    if (!focused || dialog) return;
    const onKey = (event: KeyboardEvent) => {
      const at = event.target as HTMLElement;
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.defaultPrevented)
        return;
      if (at.isContentEditable || at.closest("input, textarea, select, [role=dialog], [role=menu]"))
        return;
      const key = event.key.toLowerCase();
      if (key === "m") void turnMic(!mic);
      else if (key === "v") void turnCamera(!camera);
      else if (key === "h") flipHand();
      else if (key === "c") show("chat");
      else if (key === "p") show("people");
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const leave = (event: React.MouseEvent) => {
    if (!runs || seats.length < 2) return hangUp();
    menu.open(event, [
      { label: t("Salir de la videollamada"), onClick: hangUp },
      {
        label: t("Terminar para todos"),
        danger: true,
        onClick: () => void did(callEnd({ data: { callId: call.id } })),
      },
    ]);
  };
  return (
    <div data-ui="call-room" className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-10 shrink-0 items-center gap-3 px-3 text-sm">
        <h2 className="min-w-0 truncate font-semibold">{call.name}</h2>
        <span className="text-xs text-faint">
          <Clock since={call.createdAt} />
        </span>
        <span className="flex-1" />
        {recording ? (
          <span
            data-ui="call-recording"
            title={t("Graba {0}", { 0: recording.by })}
            className="flex shrink-0 items-center gap-1.5 rounded-full bg-danger/20 px-2.5 py-1 text-xs font-medium text-danger"
          >
            <span className="size-2 rounded-full bg-danger motion-safe:animate-pulse" />
            {recording.state === "stopping" ? (
              t("Guardando…")
            ) : (
              <>
                {t("Grabando")} <Clock since={recording.startedAt} />
              </>
            )}
          </span>
        ) : null}
      </header>
      {reconnecting ? (
        <p role="status" className="shrink-0 bg-danger/20 px-3 py-1.5 text-center text-sm">
          {t("Se perdió la conexión. Volviendo a conectar…")}
        </p>
      ) : null}
      {mute ? (
        <button
          type="button"
          onClick={letSound}
          className="flex shrink-0 items-center justify-center gap-2 bg-accent px-3 py-2 text-sm font-medium text-accent-fg"
        >
          <Volume2 className="size-4" />
          {t("Activar el sonido")}
        </button>
      ) : null}
      {asking && panel !== "people" ? (
        <button
          type="button"
          onClick={() => setPanel("people")}
          className="shrink-0 bg-accent/15 px-3 py-2 text-sm"
        >
          {asking === 1
            ? t("1 persona quiere entrar")
            : t("{0} personas quieren entrar", { 0: asking })}
        </button>
      ) : null}
      <div className="relative flex min-h-0 flex-1">
        <Stage pinned={pinned} onPin={setPinned} />
        {panel === "people" ? (
          <Panel ui="call-people" title={t("Personas")} onClose={() => setPanel(null)}>
            <People call={call} onPin={setPinned} />
          </Panel>
        ) : panel === "chat" ? (
          <Panel ui="call-chat" title={t("Chat de la videollamada")} onClose={() => setPanel(null)}>
            <CallChat call={call} />
          </Panel>
        ) : null}
      </div>
      <div
        role="toolbar"
        aria-label={t("Controles de la videollamada")}
        className="flex shrink-0 flex-wrap items-center justify-center gap-2 p-3"
      >
        {canCapture() ? (
          <>
            <Tool
              icon={mic ? Mic : MicOff}
              label={t("Micrófono")}
              hint={mic ? t("Apagar el micrófono (M)") : t("Encender el micrófono (M)")}
              on={mic}
              off={!mic}
              onClick={() => void turnMic(!mic)}
            />
            <Tool
              icon={camera ? Video : VideoOff}
              label={t("Cámara")}
              hint={camera ? t("Apagar la cámara (V)") : t("Encender la cámara (V)")}
              on={camera}
              off={!camera}
              onClick={() => void turnCamera(!camera)}
            />
          </>
        ) : null}
        {canShare() ? (
          <Tool
            icon={MonitorUp}
            label={t("Compartir pantalla")}
            hint={screen ? t("Dejar de compartir") : t("Compartir pantalla")}
            on={screen}
            onClick={() => void shareScreen(!screen)}
          />
        ) : null}
        <Tool
          icon={Hand}
          label={t("Levantar la mano")}
          hint={hand ? t("Bajar la mano (H)") : t("Levantar la mano (H)")}
          on={hand}
          onClick={flipHand}
        />
        <Tool
          icon={MessageSquare}
          label={t("Chat")}
          hint={t("Chat de la videollamada (C)")}
          on={panel === "chat"}
          count={unread}
          onClick={() => show("chat")}
        />
        <Tool
          icon={Users}
          label={t("Personas")}
          hint={t("Personas (P)")}
          on={panel === "people"}
          count={asking}
          onClick={() => show("people")}
        />
        {recording && runs ? (
          <Tool
            icon={Square}
            label={t("Detener la grabación")}
            hint={t("Detener la grabación")}
            onClick={() => void did(callStopRecord({ data: { callId: call.id } }))}
          />
        ) : !recording && runs && can(PERMISSION.callsRecord) && can(PERMISSION.filesUpload) ? (
          <Tool
            icon={CircleDot}
            label={t("Grabar")}
            hint={t("Grabar la videollamada")}
            onClick={() => setDialog("record")}
          />
        ) : null}
        {canCapture() ? (
          <Tool
            icon={Settings2}
            label={t("Dispositivos")}
            hint={t("Cámara, micrófono y altavoz")}
            onClick={() => setDialog("devices")}
          />
        ) : null}
        <Tool
          icon={PhoneOff}
          label={t("Colgar")}
          hint={t("Salir de la videollamada")}
          danger
          onClick={leave}
        />
      </div>
      {menu.element}
      {dialog === "devices" ? (
        <Modal title={t("Dispositivos")} onClose={() => setDialog(null)}>
          <Devices asked={mic || camera} />
        </Modal>
      ) : null}
      {dialog === "record" ? <RecordDialog call={call} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}
