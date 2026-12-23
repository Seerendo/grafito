import {
  ChevronUp,
  CircleDot,
  Ellipsis,
  Hand,
  LayoutGrid,
  Link2,
  Maximize,
  MessageSquare,
  Mic,
  MicOff,
  Minimize,
  MonitorUp,
  PhoneOff,
  Square,
  UserPlus,
  Users,
  Video,
  VideoOff,
  Volume2,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { choose, useChoices, type View } from "@/app/calls/choices";
import { deviceItems } from "@/app/calls/devices";
import { copyLink } from "@/app/calls/live";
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
import type { ContextItem } from "@/components/ui/ContextMenu";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { clock, runsCall, type Call } from "@/domain/calls";
import { PERMISSION } from "@/domain/permissions";
import { callEnd, callStopRecord } from "@/server/calls.functions";
import { Devices } from "./Devices";
import { PLAIN, PRIMARY } from "./Lobby";
import { RecordDialog } from "./Record";
import { CallChat, Invite, Panel, People } from "./Side";
import { Stage } from "./Stage";
import { useSize } from "./use-size";

function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="tabular-nums">{clock(now - since)}</span>;
}

/** A button of the bar: its picture with its name under it, or only the picture on a narrow window. */
function Tool({
  icon: Icon,
  label,
  short = label,
  hint,
  roomy,
  on,
  off = false,
  count = 0,
  onClick,
  onMore,
  more,
}: {
  icon: LucideIcon;
  label: string;
  /** What is read under it. */
  short?: string;
  /** What a click does, with its key. */
  hint: string;
  roomy: boolean;
  /** Pressed, for the ones that stay so. */
  on?: boolean;
  /** Painted as something turned off that others miss. */
  off?: boolean;
  count?: number;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** The arrow beside it, with more to choose, and its name. */
  onMore?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  more?: string;
}) {
  return (
    <div className="flex shrink-0 items-stretch">
      <button
        type="button"
        aria-label={count ? `${label} (${count})` : label}
        aria-pressed={on}
        title={hint}
        onClick={onClick}
        className={`flex flex-col items-center justify-center gap-1 rounded-lg hover:bg-elevated ${
          roomy ? "h-14 min-w-17 px-2" : "size-11"
        } ${off ? "text-danger" : on ? "text-accent" : "text-fg"}`}
      >
        <span className="relative">
          <Icon className="size-5.5" />
          <Count value={count} className="-top-2 -right-3" />
        </span>
        {roomy ? <span className="text-[11px] leading-none whitespace-nowrap">{short}</span> : null}
      </button>
      {onMore && roomy ? (
        <button
          type="button"
          aria-label={more}
          aria-haspopup="menu"
          title={more}
          onClick={onMore}
          className="grid w-6 place-items-center rounded-lg text-muted hover:bg-elevated hover:text-fg"
        >
          <ChevronUp className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

const VIEWS: { view: View; label: string }[] = [
  { view: "auto", label: "Vista automática" },
  { view: "grid", label: "En mosaico" },
  { view: "speaker", label: "Quien habla, en grande" },
];

/** A part of the window over the whole screen, where the browser can. */
function useWholeScreen() {
  const ref = useRef<HTMLDivElement>(null);
  const [whole, setWhole] = useState(false);
  useEffect(() => {
    const read = () => setWhole(document.fullscreenElement === ref.current && !!ref.current);
    document.addEventListener("fullscreenchange", read);
    return () => document.removeEventListener("fullscreenchange", read);
  }, []);
  const flip = () =>
    void (whole ? document.exitFullscreen() : ref.current?.requestFullscreen())?.catch(
      () => undefined,
    );
  return { ref, whole, flip, able: typeof document !== "undefined" && document.fullscreenEnabled };
}

/** Nobody else is there yet: who is being called, and how to bring somebody. */
function Alone({ call, onInvite }: { call: Call; onInvite: () => void }) {
  const called = call.people.filter((person) => person.state === "invited");
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-14 z-1 flex justify-center px-4">
      <section
        data-ui="call-alone"
        className="pointer-events-auto grid w-full max-w-sm gap-3 rounded-xl border border-line bg-surface p-4 text-sm shadow-2xl"
      >
        <div>
          <h3 className="font-semibold">
            {called.length
              ? t("Llamando a {0}…", { 0: called.map((person) => person.name).join(", ") })
              : t("Solo estás tú")}
          </h3>
          <p className="mt-1 text-muted">
            {t("Llama a alguien o manda el enlace a quien quieras que venga.")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onInvite} className={`${PRIMARY} flex-1`}>
            <UserPlus className="size-4" />
            {t("Llamar")}
          </button>
          <button type="button" onClick={() => copyLink(call.id)} className={`${PLAIN} flex-1`}>
            <Link2 className="size-4" />
            {t("Copiar el enlace")}
          </button>
        </div>
      </section>
    </div>
  );
}

/** Narrower than this, the bar keeps what is used all the time and the rest goes to «Más». */
const ROOMY = 820;

/** The call itself: the people, the bar under them, and the panel beside. */
export function CallRoom({ call }: { call: Call }) {
  const { mic, camera, screen, reconnecting, mute, unread, seats } = useSession();
  const me = useChatLive((state) => state.me);
  const can = usePermissions();
  const { focused } = useWindowInfo();
  const [panel, setPanel] = useState<"people" | "chat" | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"devices" | "record" | "invite" | null>(null);
  const view = useChoices((state) => state.view);
  const menu = useContextMenu();
  const screenful = useWholeScreen();
  const [box, { width }] = useSize<HTMLDivElement>();
  const roomy = width >= ROOMY;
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
      else if (key === "f" && screenful.able) screenful.flip();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** A menu over the button that opens it, also with the keyboard. */
  const over = (event: React.MouseEvent<HTMLButtonElement>, items: ContextItem[]) => {
    const at = event.currentTarget.getBoundingClientRect();
    menu.openAt(at.left, at.top - 6, items);
  };
  const devicesOf =
    (...kinds: MediaDeviceKind[]) =>
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const at = event.currentTarget.getBoundingClientRect();
      void deviceItems(kinds).then((items) => menu.openAt(at.left, at.top - 6, items));
    };
  const leave = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (!runs || seats.length < 2) return hangUp();
    over(event, [
      { label: t("Salir de la videollamada"), onClick: hangUp },
      {
        label: t("Terminar para todos"),
        danger: true,
        onClick: () => void did(callEnd({ data: { callId: call.id } })),
      },
    ]);
  };
  const views: ContextItem[] = VIEWS.map((item) => ({
    label: t(item.label),
    checked: item.view === view,
    onClick: () => {
      setPinned(null);
      choose({ view: item.view });
    },
  }));
  const record = !runs
    ? null
    : recording
      ? {
          icon: Square,
          label: t("Detener la grabación"),
          short: t("Detener"),
          run: () => void did(callStopRecord({ data: { callId: call.id } })),
        }
      : can(PERMISSION.callsRecord) && can(PERMISSION.filesUpload)
        ? {
            icon: CircleDot,
            label: t("Grabar"),
            short: t("Grabar"),
            run: () => setDialog("record"),
          }
        : null;
  const more: ContextItem[] = [
    ...(roomy
      ? []
      : [
          { label: hand ? t("Bajar la mano") : t("Levantar la mano"), onClick: flipHand },
          ...(canShare()
            ? [
                {
                  label: screen ? t("Dejar de compartir") : t("Compartir pantalla"),
                  onClick: () => void shareScreen(!screen),
                },
              ]
            : []),
          ...(record ? [{ label: record.label, onClick: record.run }] : []),
        ]),
    { label: t("Llamar a más personas"), onClick: () => setDialog("invite") },
    { label: t("Copiar el enlace"), onClick: () => copyLink(call.id) },
    ...(canCapture() ? [{ label: t("Dispositivos"), onClick: () => setDialog("devices") }] : []),
  ];
  const corner =
    "flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted hover:bg-elevated hover:text-fg";
  return (
    <div ref={box} data-ui="call-room" className="flex min-h-0 flex-1 flex-col bg-inset">
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-surface pr-2 pl-4 text-sm">
        <h2 className="min-w-0 truncate font-semibold">{call.name}</h2>
        <span className="shrink-0 text-xs text-muted">
          <Clock since={call.createdAt} />
        </span>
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
        <span className="flex-1" />
        <button
          type="button"
          aria-label={t("Vista")}
          aria-haspopup="menu"
          title={t("Cómo se ve a las personas")}
          onClick={(event) => {
            const at = event.currentTarget.getBoundingClientRect();
            menu.openAt(at.left, at.bottom + 4, views);
          }}
          className={corner}
        >
          <LayoutGrid className="size-4" />
          {roomy ? t("Vista") : null}
        </button>
        {screenful.able ? (
          <button
            type="button"
            aria-label={t("Pantalla completa")}
            title={t("Pantalla completa (F)")}
            onClick={screenful.flip}
            className={corner}
          >
            <Maximize className="size-4" />
          </button>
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
          className="shrink-0 bg-accent px-3 py-2 text-sm font-medium text-accent-fg"
        >
          {asking === 1
            ? t("1 persona quiere entrar")
            : t("{0} personas quieren entrar", { 0: asking })}
        </button>
      ) : null}
      <div className="relative flex min-h-0 flex-1">
        <div ref={screenful.ref} className="relative flex min-h-0 min-w-0 flex-1 bg-inset">
          <Stage pinned={pinned} onPin={setPinned} />
          {seats.length === 1 && !screenful.whole ? (
            <Alone call={call} onInvite={() => setDialog("invite")} />
          ) : null}
          {screenful.whole ? (
            <button
              type="button"
              aria-label={t("Salir de la pantalla completa")}
              title={t("Salir de la pantalla completa")}
              onClick={screenful.flip}
              className="absolute bottom-4 left-1/2 z-1 grid size-11 -translate-x-1/2 place-items-center rounded-full bg-black/60 text-white"
            >
              <Minimize className="size-5" />
            </button>
          ) : null}
        </div>
        {panel === "people" ? (
          <Panel ui="call-people" title={t("Personas")} onClose={() => setPanel(null)}>
            <People call={call} onPin={setPinned} onInvite={() => setDialog("invite")} />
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
        className={`grid shrink-0 grid-cols-[1fr_auto_1fr] items-center border-t border-line bg-surface ${roomy ? "px-3 py-1.5" : "px-1 py-2"}`}
      >
        <div className="flex items-center justify-self-start">
          {canCapture() ? (
            <>
              <Tool
                icon={mic ? Mic : MicOff}
                label={t("Micrófono")}
                hint={mic ? t("Apagar el micrófono (M)") : t("Encender el micrófono (M)")}
                roomy={roomy}
                off={!mic}
                onClick={() => void turnMic(!mic)}
                more={t("Elegir el sonido")}
                onMore={devicesOf("audioinput", "audiooutput")}
              />
              <Tool
                icon={camera ? Video : VideoOff}
                label={t("Cámara")}
                hint={camera ? t("Apagar la cámara (V)") : t("Encender la cámara (V)")}
                roomy={roomy}
                off={!camera}
                onClick={() => void turnCamera(!camera)}
                more={t("Elegir la cámara")}
                onMore={devicesOf("videoinput")}
              />
            </>
          ) : null}
        </div>
        <div className="flex items-center">
          <Tool
            icon={Users}
            label={t("Personas")}
            hint={t("Personas (P)")}
            roomy={roomy}
            on={panel === "people"}
            count={asking}
            onClick={() => show("people")}
          />
          <Tool
            icon={MessageSquare}
            label={t("Chat")}
            hint={t("Chat de la videollamada (C)")}
            roomy={roomy}
            on={panel === "chat"}
            count={unread}
            onClick={() => show("chat")}
          />
          {roomy ? (
            <>
              {canShare() ? (
                <Tool
                  icon={MonitorUp}
                  label={t("Compartir pantalla")}
                  short={t("Compartir")}
                  hint={screen ? t("Dejar de compartir") : t("Compartir pantalla")}
                  roomy
                  on={screen}
                  onClick={() => void shareScreen(!screen)}
                />
              ) : null}
              <Tool
                icon={Hand}
                label={t("Levantar la mano")}
                short={t("Mano")}
                hint={hand ? t("Bajar la mano (H)") : t("Levantar la mano (H)")}
                roomy
                on={hand}
                onClick={flipHand}
              />
              {record ? (
                <Tool
                  icon={record.icon}
                  label={record.label}
                  short={record.short}
                  hint={record.label}
                  roomy
                  off={recording !== null}
                  onClick={record.run}
                />
              ) : null}
            </>
          ) : null}
          <Tool
            icon={Ellipsis}
            label={t("Más")}
            hint={t("Más opciones")}
            roomy={roomy}
            onClick={(event) => over(event, more)}
          />
        </div>
        <button
          type="button"
          aria-label={t("Colgar")}
          title={t("Salir de la videollamada")}
          onClick={leave}
          className={`mr-1 flex h-10 items-center justify-center gap-2 justify-self-end rounded-lg bg-danger text-sm font-medium text-white ${roomy ? "px-4" : "w-12"}`}
        >
          <PhoneOff className="size-5" />
          {roomy ? t("Colgar") : null}
        </button>
      </div>
      {menu.element}
      {dialog === "devices" ? (
        <Modal title={t("Dispositivos")} onClose={() => setDialog(null)}>
          <Devices asked={mic || camera} />
        </Modal>
      ) : null}
      {dialog === "invite" ? <Invite call={call} onClose={() => setDialog(null)} /> : null}
      {dialog === "record" ? <RecordDialog call={call} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}
