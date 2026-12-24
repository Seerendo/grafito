import { Video } from "lucide-react";
import { useEffect, useState } from "react";
import { useCallsAvailable } from "@/app/calls/available";
import { openCalls, putOpen, useCallsLive } from "@/app/calls/live";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { callOfConversation, callStart } from "@/server/calls.functions";

/** Call the people of a conversation, or join the call it has going on. */
export function CallButton({
  conversationId,
  mayStart = true,
}: {
  conversationId: string;
  mayStart?: boolean;
}) {
  const available = useCallsAvailable();
  const call = useCallsLive((state) => state.open[conversationId]);
  const current = useCallsLive((state) => state.current);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!available || call !== undefined) return;
    let alive = true;
    void callOfConversation({ data: { conversationId } })
      .catch(() => null)
      .then((answer) => {
        if (alive && answer?.ok) putOpen(conversationId, answer.call);
      });
    return () => {
      alive = false;
    };
  }, [available, call, conversationId]);
  if (!available) return null;
  if (call)
    return (
      <button
        type="button"
        data-ui="call-join"
        onClick={() => openCalls(call.id)}
        className="flex h-9 shrink-0 items-center gap-2 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg"
      >
        <Video className="size-4" />
        {current === call.id ? t("Ver") : t("Unirse")}
      </button>
    );
  if (!mayStart) return null;
  const start = async () => {
    setBusy(true);
    const answer = await callStart({ data: { conversationId } }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return toast(answer?.error ?? "No se pudo completar.", "danger");
    // Whoever calls goes straight in; one that was there already shows its door first.
    openCalls(answer.id, answer.started ? { mic: true, camera: true } : undefined);
  };
  return (
    <button
      type="button"
      data-ui="call-start"
      aria-label={t("Videollamada")}
      title={t("Videollamada")}
      disabled={busy}
      onClick={() => void start()}
      className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-50"
    >
      <Video className="size-4" />
    </button>
  );
}
