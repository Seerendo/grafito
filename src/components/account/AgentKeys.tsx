import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { intl, t } from "@/app/i18n";
import { TextAction } from "@/components/ui/TextAction";
import { AGENT_KEY_DAYS, AGENT_PATH, AGENT_VISIT_DAYS } from "@/domain/federation/agents";
import { copyText } from "@/lib/clipboard";
import { makeAgentKey, myAgentKeys, revokeAgentKey } from "@/server/agent-keys.functions";

/** For whoever visits from another instance: reading with an assistant what is shared with them here. */

type State = Awaited<ReturnType<typeof myAgentKeys>>;
const FIELD = "h-11 min-w-0 rounded-md border border-line bg-inset px-3 text-sm";

function Copyable({ value, label, ui }: { value: string; label: string; ui: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div data-ui={ui} className="flex items-center gap-2 text-sm">
      <code className="min-w-0 flex-1 truncate rounded bg-inset px-2 py-1 text-xs">{value}</code>
      <button
        type="button"
        aria-label={label}
        onClick={() => void copyText(value).then(() => setCopied(true))}
        className="grid size-11 shrink-0 place-items-center text-faint hover:text-fg"
      >
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}

export function AgentKeys() {
  const [state, setState] = useState<State | null>(null);
  const [name, setName] = useState("");
  const [days, setDays] = useState<number>(AGENT_KEY_DAYS[1]);
  const [fresh, setFresh] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState("");
  const load = useCallback(
    () =>
      myAgentKeys()
        .then(setState)
        .catch(() => setError("No se pudo leer. Vuelve a intentarlo.")),
    [],
  );
  useEffect(() => void load(), [load]);

  const run = async (action: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    setBusy(true);
    setError("");
    const result = await action().catch(() => ({
      ok: false as const,
      error: "No se pudo guardar. Vuelve a intentarlo.",
    }));
    if (!result.ok) setError(result.error);
    await load();
    setBusy(false);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setFresh("");
    void run(async () => {
      const made = await makeAgentKey({ data: { name, days } });
      if (made.ok) {
        setFresh(made.key);
        setName("");
      }
      return made;
    });
  };
  const when = (at: number) => new Date(at).toLocaleDateString(intl());

  return (
    <section data-ui="agent-keys" className="space-y-4">
      {state ? (
        <>
          <p className="text-sm text-muted">
            {t(
              "Con una clave, tu asistente (Claude, un IDE…) puede listar, buscar y leer lo que compartieron contigo aquí. No puede cambiar nada.",
            )}
          </p>
          <p className="text-sm">
            {t("Lo que lea tu asistente sale de «{0}» y llega a la empresa que lo ofrece.", {
              0: state.host,
            })}
          </p>
          <div>
            <p className="text-sm text-muted">{t("Dirección del servidor MCP")}</p>
            <Copyable
              key="address"
              ui="agent-address"
              value={window.location.origin + AGENT_PATH}
              label={t("Copiar dirección")}
            />
          </div>
          {state.on ? (
            <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
              <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
                {t("Nombre")}
                <input
                  name="agent-name"
                  value={name}
                  maxLength={60}
                  required
                  onChange={(event) => setName(event.target.value)}
                  className={FIELD}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                {t("Caducidad")}
                <select
                  name="agent-days"
                  value={days}
                  onChange={(event) => setDays(Number(event.target.value))}
                  className={FIELD}
                >
                  {AGENT_KEY_DAYS.map((item) => (
                    <option key={item} value={item}>
                      {item === 1 ? t("1 día") : t("{0} días", { 0: item })}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="submit"
                disabled={busy}
                className="h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated disabled:opacity-60"
              >
                {t("Crear clave")}
              </button>
            </form>
          ) : null}
          <p className="text-xs text-muted">
            {t("Una clave se para si pasas {0} días sin entrar aquí, y sigue cuando vuelves.", {
              0: AGENT_VISIT_DAYS,
            })}
          </p>
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      {fresh ? (
        <div role="status" className="rounded-md border border-accent/50 bg-elevated p-3 text-sm">
          <p className="text-xs text-muted">{t("Cópiala ahora: no se volverá a mostrar.")}</p>
          <Copyable key={fresh} ui="agent-fresh" value={fresh} label={t("Copiar clave")} />
        </div>
      ) : null}
      {state?.keys.length ? (
        <ul className="overflow-hidden rounded-lg border border-line bg-surface">
          {state.keys.map((key) => (
            <li
              key={key.id}
              data-key={key.name}
              className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-b-0"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate">{key.name}</span>
                <span className="block text-xs text-muted">
                  {key.prefix}… ·{" "}
                  {key.usedAt
                    ? t("usada {0}", { 0: new Date(key.usedAt).toLocaleString(intl()) })
                    : t("sin usar")}{" "}
                  · {t("caduca el {0}", { 0: when(key.expiresAt) })}
                </span>
              </span>
              {confirming === key.id ? (
                <span className="flex items-center gap-3">
                  <span className="text-muted">{t("¿Revocar?")}</span>
                  <TextAction
                    tone="danger"
                    onClick={() => {
                      setConfirming("");
                      setFresh("");
                      void run(() => revokeAgentKey({ data: { id: key.id } }));
                    }}
                  >
                    {t("Sí")}
                  </TextAction>
                  <TextAction onClick={() => setConfirming("")}>{t("No")}</TextAction>
                </span>
              ) : (
                <TextAction tone="danger" onClick={() => setConfirming(key.id)}>
                  {t("Revocar")}
                </TextAction>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
