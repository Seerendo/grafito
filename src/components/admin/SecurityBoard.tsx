import { useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { NotRead } from "@/components/ui/NotRead";
import { TextField } from "@/components/ui/TextField";
import { Switch } from "@/components/ui/Switch";
import { clamavAdminState, probeClamav, saveClamavSettings } from "@/server/clamav.functions";
import { usePluginEnabled } from "@/app/plugins";
import { MAX_KEEP_DAYS, MAX_KEEP_MESSAGES, MIN_KEEP_MESSAGES } from "@/domain/chat";
import type { Keep } from "@/server/chat";
import { chatRetention, saveChatRetention } from "@/server/chat.functions";
import { retentionPreview, retentionState, saveRetention } from "@/server/retention.functions";
import { RETENTION_UNITS, type RetentionPolicy, type RetentionUnit } from "@/domain/retention";

/** ClamAV host, port and scan timeout administration. */

type State = Extract<Awaited<ReturnType<typeof clamavAdminState>>, { ok: true }>;
type Status = "off" | "up" | "down";

export function AntivirusBoard() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    void clamavAdminState()
      .then((next) => {
        if (!alive) return;
        if (!next.ok) setError(t("Sin permiso para configurar la seguridad."));
        else setState(next);
      })
      .catch(() => {
        if (alive) setError(t("No se pudo leer la configuración."));
      });
    return () => {
      alive = false;
    };
  }, []);

  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!state) return <p className="text-sm text-muted">{t("Cargando…")}</p>;
  return <AntivirusForm state={state} onSaved={setState} />;
}

/** What is deleted by itself: old files, and old messages of the chat. */
export function CleanupBoard() {
  const chat = usePluginEnabled("chat");
  return (
    <div className="space-y-6">
      <RetentionForm />
      {chat ? <ChatRetentionForm /> : null}
    </div>
  );
}

const UNIT_LABEL: Record<RetentionUnit, string> = {
  never: "Nunca",
  minutes: "Minutos",
  hours: "Horas",
  days: "Días",
  months: "Meses",
  years: "Años",
};

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/**
 * File retention: documents untouched for longer than the period are deleted for good from the
 * whole system (no trash). Saving shows what it would delete now and asks first.
 */
function RetentionForm() {
  const [policy, setPolicy] = useState<RetentionPolicy | null>(null);
  const [amount, setAmount] = useState("12");
  const [unit, setUnit] = useState<RetentionUnit>("never");
  const [scope, setScope] = useState<"files" | "all">("files");
  const [confirming, setConfirming] = useState<{ documents: number; bytes: number } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const [unread, setUnread] = useState(false);
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    let alive = true;
    void retentionState()
      .then((answer) => {
        if (!alive) return;
        setUnread(!answer.ok);
        if (!answer.ok) return;
        setPolicy(answer.policy);
        setUnit(answer.policy.unit);
        setScope(answer.policy.scope);
        if (answer.policy.amount) setAmount(String(answer.policy.amount));
      })
      .catch(() => alive && setUnread(true));
    return () => {
      alive = false;
    };
  }, [asked]);

  const wanted = (): RetentionPolicy => ({
    amount: unit === "never" ? 0 : Math.max(1, Math.round(Number(amount) || 0)),
    unit,
    scope,
  });

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await saveRetention({ data: wanted() });
      setConfirming(null);
      if (!result.ok) setMessage({ ok: false, text: result.error });
      else {
        setPolicy(result.policy);
        setMessage({
          ok: true,
          text:
            result.deleted > 0
              ? t("Guardado. Se eliminaron {0} documentos.", { 0: result.deleted })
              : t("Guardado."),
        });
      }
    } catch {
      setMessage({ ok: false, text: t("No se pudo guardar.") });
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // Turning it off needs no question; anything else shows what goes first.
    if (unit === "never") return void save();
    setBusy(true);
    setMessage(null);
    const preview = await retentionPreview({ data: wanted() }).catch(() => null);
    setBusy(false);
    // Without knowing what goes there is nothing to confirm: what is deleted does not come back.
    if (!preview?.ok)
      return setMessage({ ok: false, text: t("No se pudo calcular qué se eliminaría.") });
    setConfirming({ documents: preview.documents, bytes: preview.bytes });
  };

  if (!policy) return unread ? <NotRead onRetry={() => setAsked((count) => count + 1)} /> : null;
  return (
    <form
      data-ui="retention"
      onSubmit={(event) => void submit(event)}
      className="space-y-5 rounded-lg border border-line bg-surface p-4"
    >
      <div>
        <h2 className="text-base font-semibold">{t("Limpieza de archivos")}</h2>
        <p className="mt-1 text-sm text-muted">
          {t(
            "Los documentos que lleven más tiempo que este sin cambios se eliminan definitivamente de todo el sistema: no pasan por la papelera y no se pueden recuperar.",
          )}
        </p>
      </div>
      <div className="grid gap-3 @3xl:grid-cols-3">
        <label className="flex flex-col gap-1 text-sm">
          {t("Eliminar tras")}
          <input
            type="number"
            min={1}
            aria-label={t("Cantidad")}
            disabled={unit === "never"}
            value={unit === "never" ? "" : amount}
            onChange={(event) => setAmount(event.target.value)}
            className="h-11 rounded-md border border-line bg-inset px-3 disabled:opacity-50"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("Unidad")}
          <select
            value={unit}
            onChange={(event) => setUnit(event.target.value as RetentionUnit)}
            className="h-11 rounded-md border border-line bg-inset px-3"
          >
            {RETENTION_UNITS.map((item) => (
              <option key={item} value={item}>
                {t(UNIT_LABEL[item])}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("Qué se limpia")}
          <select
            value={scope}
            onChange={(event) => setScope(event.target.value as "files" | "all")}
            className="h-11 rounded-md border border-line bg-inset px-3"
          >
            <option value="files">{t("Archivos subidos")}</option>
            <option value="all">{t("Archivos y notas")}</option>
          </select>
        </label>
      </div>
      <p className="text-xs text-faint">
        {t("Las copias de seguridad (backups) guardan lo eliminado hasta que caducan.")}
      </p>
      {confirming ? (
        <div
          data-ui="retention-confirm"
          className="space-y-3 rounded-md border border-danger/50 bg-danger/5 p-3 text-sm"
        >
          <p>
            {confirming.documents
              ? t(
                  "Ahora mismo se eliminarían definitivamente {0} documentos ({1}). ¿Guardar la política?",
                  { 0: confirming.documents, 1: megabytes(confirming.bytes) },
                )
              : t("Ahora mismo no se eliminaría ningún documento. ¿Guardar la política?")}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void save()}
              className="h-10 rounded-md bg-danger px-4 font-medium text-white disabled:opacity-50"
            >
              {t("Guardar y eliminar")}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(null)}
              className="h-10 rounded-md border border-line px-4 hover:bg-elevated"
            >
              {t("Cancelar")}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <button
            type="submit"
            disabled={busy}
            className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
          >
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
          {message ? (
            <p className={`text-sm ${message.ok ? "text-accent" : "text-danger"}`}>
              {message.text}
            </p>
          ) : null}
        </div>
      )}
    </form>
  );
}

function AntivirusForm({ state, onSaved }: { state: State; onSaved: (next: State) => void }) {
  const initial = state.settings;
  const [enabled, setEnabled] = useState(initial.enabled);
  const [host, setHost] = useState(initial.host);
  const [port, setPort] = useState(String(initial.port));
  const [timeout, setTimeoutSeconds] = useState(String(initial.timeoutSeconds));
  const [status, setStatus] = useState<Status | null>(state.status);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<"save" | "check" | null>(null);

  const values = () => ({
    enabled,
    host,
    port: Math.round(Number(port) || 0),
    timeoutSeconds: Math.round(Number(timeout) || 0),
  });

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy("save");
    setMessage(null);
    try {
      const result = await saveClamavSettings({ data: values() });
      if (!result.ok) setMessage({ ok: false, text: result.error });
      else {
        setMessage({ ok: true, text: "Guardado." });
        const next = await clamavAdminState();
        if (next.ok) {
          onSaved(next);
          setStatus(next.status);
        }
      }
    } catch {
      setMessage({ ok: false, text: "No se pudo guardar." });
    } finally {
      setBusy(null);
    }
  };

  const check = async () => {
    setBusy("check");
    setMessage(null);
    try {
      const result = await probeClamav({ data: { host, port: Math.round(Number(port) || 0) } });
      if (!result.ok) {
        setMessage({ ok: false, text: result.error });
        return;
      }
      setStatus(result.status);
    } catch {
      setMessage({ ok: false, text: "No se pudo comprobar." });
      setStatus("down");
    } finally {
      setBusy(null);
    }
  };

  const statusText =
    status === "up"
      ? t("ClamAV responde.")
      : status === "down"
        ? t("ClamAV no responde.")
        : status === "off" || !enabled
          ? t("El antivirus está apagado.")
          : t("Pulsa Comprobar para ver si responde.");

  return (
    <form
      onSubmit={(event) => void save(event)}
      className="space-y-5 rounded-lg border border-line bg-surface p-4"
    >
      <p className={`text-sm ${status === "up" ? "text-accent" : "text-muted"}`}>{statusText}</p>
      <Switch
        checked={enabled}
        onChange={(next) => {
          setEnabled(next);
          setStatus(null);
        }}
        label={t("Activar el antivirus")}
      />
      <div className="grid gap-3 @3xl:grid-cols-2">
        <TextField
          label={t("Servidor")}
          value={host}
          onChange={(value) => {
            setHost(value);
            setStatus(null);
          }}
          autoComplete="off"
          optional
        />
        <TextField
          label={t("Puerto")}
          value={port}
          onChange={(value) => {
            setPort(value);
            setStatus(null);
          }}
          autoComplete="off"
          type="number"
        />
        <TextField
          label={t("Tiempo de espera (segundos)")}
          value={timeout}
          onChange={setTimeoutSeconds}
          autoComplete="off"
          type="number"
        />
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <button
          type="submit"
          disabled={busy !== null}
          className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
        >
          {busy === "save" ? t("Guardando…") : t("Guardar")}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void check()}
          className="h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated disabled:opacity-50"
        >
          {busy === "check" ? t("Comprobando…") : t("Comprobar")}
        </button>
        {message ? (
          <p className={`text-sm ${message.ok ? "text-accent" : "text-danger"}`}>
            {t(message.text)}
          </p>
        ) : null}
      </div>
    </form>
  );
}

/** How long the chat keeps its messages, and how many of each conversation. */
function ChatRetentionForm() {
  const [saved, setSaved] = useState<Keep | null>(null);
  const [days, setDays] = useState("");
  const [most, setMost] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [unread, setUnread] = useState(false);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    let alive = true;
    void chatRetention()
      .then((answer) => {
        if (!alive) return;
        setUnread(!answer.ok);
        if (!answer.ok) return;
        const { keep } = answer;
        setSaved(keep);
        setDays(keep.days ? String(keep.days) : "");
        setMost(keep.messages ? String(keep.messages) : "");
      })
      .catch(() => alive && setUnread(true));
    return () => {
      alive = false;
    };
  }, [asked]);
  if (saved === null)
    return unread ? <NotRead onRetry={() => setAsked((count) => count + 1)} /> : null;
  const wanted = { days: Number(days) || 0, messages: Number(most) || 0 };
  const less = (now: number, before: number) => now > 0 && (!before || now < before);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const answer = await saveChatRetention({ data: wanted }).catch(() => null);
    if (answer?.ok) setSaved(wanted);
    setMessage(
      answer?.ok
        ? { ok: true, text: "Guardado." }
        : { ok: false, text: answer?.error ?? "No se pudo guardar." },
    );
  };
  const field = (
    label: string,
    value: string,
    set: (value: string) => void,
    min: number,
    max: number,
  ) => (
    <label className="flex w-56 flex-col gap-1 text-sm">
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={1}
        value={value}
        placeholder={t("Sin límite")}
        onChange={(event) => {
          set(event.target.value);
          setMessage(null);
        }}
        className="h-11 rounded-md border border-line bg-inset px-3"
      />
    </label>
  );
  return (
    <form
      data-ui="chat-retention"
      onSubmit={(event) => void save(event)}
      className="space-y-4 rounded-lg border border-line bg-surface p-4"
    >
      <div>
        <h2 className="text-base font-semibold">{t("Mensajes del chat")}</h2>
        <p className="mt-1 text-sm text-muted">
          {t(
            "Lo que pase de estos límites se borra definitivamente, con sus archivos, empezando por lo más antiguo. Vacío: sin límite.",
          )}
        </p>
      </div>
      <div className="flex flex-wrap gap-4">
        {field(t("Mensajes por conversación"), most, setMost, MIN_KEEP_MESSAGES, MAX_KEEP_MESSAGES)}
        {field(t("Días que se guardan"), days, setDays, 1, MAX_KEEP_DAYS)}
      </div>
      {less(wanted.messages, saved.messages) ? (
        <p className="text-sm text-danger">
          {t(
            "Al guardar, en cada conversación quedan los últimos {0} mensajes. Los demás no se pueden recuperar.",
            { 0: wanted.messages },
          )}
        </p>
      ) : null}
      {less(wanted.days, saved.days) ? (
        <p className="text-sm text-danger">
          {t("Al guardar, lo anterior a {0} días se borra y no se puede recuperar.", {
            0: wanted.days,
          })}
        </p>
      ) : null}
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={wanted.days === saved.days && wanted.messages === saved.messages}
          className="h-10 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
        >
          {t("Guardar")}
        </button>
        {message ? (
          <span role="status" className={`text-sm ${message.ok ? "text-muted" : "text-danger"}`}>
            {t(message.text)}
          </span>
        ) : null}
      </div>
    </form>
  );
}
