import { Circle, DoorOpen, PhoneOff } from "lucide-react";
import { useEffect } from "react";
import { useChoices } from "@/app/calls/choices";
import { useCallsLive } from "@/app/calls/live";
import { dismiss, enter, hangUp, useSession } from "@/app/calls/session";
import { t } from "@/app/i18n";
import { useWindowView } from "@/app/window-context";
import { WindowScreen } from "@/components/chrome/WindowScreen";
import { CallRoom } from "./CallRoom";
import { Before, Lobby, Recorded } from "./Lobby";
import { PLAIN, PRIMARY } from "./look";
import { PlanPage } from "./Plans";

/** The window of the video calls: choosing one, the look before entering, and the call. */
export function CallsScreen() {
  const [place, setPlace] = useWindowView("calls");
  const { phase, callId, call, name, said, again } = useSession();
  const intent = useCallsLive((state) => state.intent);
  const wanted = place?.call ?? null;

  // Answered from its card, or called from a conversation: straight in.
  useEffect(() => {
    if (!intent) return;
    useCallsLive.setState({ intent: null });
    void enter(intent.callId, intent);
  }, [intent]);
  // The window's address follows the call, so a reload comes back to its door.
  useEffect(() => {
    if (callId && callId !== wanted && phase !== "ended") setPlace({ kind: "calls", call: callId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callId]);

  const back = () => {
    dismiss();
    setPlace({ kind: "calls" });
  };
  const mine = !wanted || wanted === callId;
  if (phase === "in" && call)
    return (
      <WindowScreen>
        <CallRoom call={call} />
      </WindowScreen>
    );
  if (phase === "waiting" || phase === "entering")
    return (
      <Middle ui="call-door">
        <DoorOpen className="size-10 text-accent" />
        <h2 className="text-lg font-semibold">{name || t("Videollamada")}</h2>
        <p role="status" className="text-sm text-muted">
          {phase === "waiting"
            ? t("Avisamos a quien dirige la videollamada. Entrarás en cuanto te deje pasar.")
            : t("Conectando…")}
        </p>
        <button
          type="button"
          onClick={() => {
            hangUp();
            setPlace({ kind: "calls" });
          }}
          className={PLAIN}
        >
          {t("Cancelar")}
        </button>
      </Middle>
    );
  if (phase === "recorded" && callId && mine)
    return (
      <Middle ui="call-recorded">
        <Circle aria-hidden="true" className="size-10 fill-danger text-danger" />
        <Recorded guest />
        <div className="flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={() => void enter(callId, useChoices.getState(), true)}
            className={PRIMARY}
          >
            {t("Entrar ahora")}
          </button>
          <button
            type="button"
            onClick={() => {
              hangUp();
              setPlace({ kind: "calls" });
            }}
            className={PLAIN}
          >
            {t("Cancelar")}
          </button>
        </div>
      </Middle>
    );
  if (phase === "ended" && callId && mine)
    return (
      <Middle ui="call-ended">
        <PhoneOff className="size-10 text-faint" />
        {name ? <h2 className="text-lg font-semibold">{name}</h2> : null}
        <p role="status" className="max-w-md text-center text-sm text-muted">
          {said}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {again ? (
            <button
              type="button"
              onClick={() => void enter(callId, useChoices.getState())}
              className={PRIMARY}
            >
              {t("Volver a entrar")}
            </button>
          ) : null}
          <button type="button" onClick={back} className={PLAIN}>
            {t("Volver a videollamadas")}
          </button>
        </div>
      </Middle>
    );
  return (
    <WindowScreen>
      {place?.plan && !wanted ? (
        <PlanPage key={place.plan} id={place.plan} onBack={() => setPlace({ kind: "calls" })} />
      ) : wanted ? (
        <Before key={wanted} callId={wanted} onBack={back} />
      ) : (
        <Lobby onPick={(id) => setPlace({ kind: "calls", call: id })} />
      )}
    </WindowScreen>
  );
}

function Middle({ ui, children }: { ui: string; children: React.ReactNode }) {
  return (
    <WindowScreen>
      <div
        data-ui={ui}
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6"
      >
        {children}
      </div>
    </WindowScreen>
  );
}
