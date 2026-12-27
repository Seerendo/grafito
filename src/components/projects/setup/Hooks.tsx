import { CircleAlert, Pencil, Plus } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PLAIN, PRIMARY, showTime } from "@/app/projects/look";
import { QUIET, SECTION, useSender } from "@/app/projects/setup";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import { Modal } from "@/components/ui/Modal";
import { copyText } from "@/lib/clipboard";
import type { DeliveryListed, HookListed } from "@/server/projects/work-hooks";
import {
  hookAgain,
  hookDeliveries,
  hookPing,
  hookSave,
  hookSet,
  hooksList,
} from "@/server/work-hooks.functions";
import { Labeled } from "../parts";
import { Actions, Alert, Check } from "./Bits";

const STATE = { on: "Encendido", off: "Apagado", paused: "Parado" } as const;

/** How one delivery went, in words. */
const saidOf = (one: DeliveryListed): string =>
  one.state === "sent"
    ? t("Entregado ({0})", { 0: one.status ?? "" })
    : [
        one.problem ? t(one.problem) : one.status ? t("Respondió {0}.", { 0: one.status }) : "",
        one.state === "failed"
          ? t("No se entregó.")
          : one.attempts
            ? t("Se intenta otra vez: {0}", { 0: one.nextAt ? showTime(one.nextAt) : "" })
            : t("Esperando"),
      ]
        .filter(Boolean)
        .join(" ");

/** Addresses outside that rules may tell. Approving one is letting data out of here. */
export function Hooks() {
  const [hooks, setHooks] = useState<HookListed[] | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<HookListed | "new" | null>(null);
  const [secret, setSecret] = useState("");
  const [removing, setRemoving] = useState<HookListed | null>(null);
  const load = useCallback(async () => {
    const answer = await hooksList({ data: {} }).catch(() => null);
    if (answer?.ok) setHooks(answer.hooks);
    setError(answer?.ok ? "" : failed(answer).error);
  }, []);
  useEffect(() => void load(), [load]);
  const { busy, send } = useSender(load);
  return (
    <section data-ui="work-hooks" className={SECTION}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-base font-semibold">{t("Webhooks")}</h2>
        <button type="button" onClick={() => setEditing("new")} className={PLAIN}>
          <Plus className="size-4" />
          {t("Nuevo webhook")}
        </button>
      </div>
      <p className="max-w-prose text-sm text-muted">
        {t(
          "Direcciones de fuera a las que las reglas de cualquier proyecto pueden avisar. Lo que se envía sale de aquí: el estado y las fechas de un paquete, sin nombres de personas; de uno reservado o confidencial, solo su referencia.",
        )}
      </p>
      <Alert text={error} />
      {!hooks ? (
        error ? null : (
          <p className="text-sm text-muted">{t("Cargando…")}</p>
        )
      ) : hooks.length === 0 ? (
        <p className="text-sm text-muted">{t("Todavía no hay ninguno.")}</p>
      ) : (
        <ul className="divide-y divide-line">
          {hooks.map((hook) => (
            <li key={hook.id} data-hook={hook.name} className="grid gap-2 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
                  <p className="font-medium">{hook.name}</p>
                  <p className="text-xs text-muted">
                    <span className="font-mono">{hook.url}</span> · {t(STATE[hook.state])} ·{" "}
                    {hook.rules === 1 ? t("1 regla") : t("{0} reglas", { 0: hook.rules })}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void send(hook.id, async () => {
                      const answer = await hookPing({ data: { id: hook.id } });
                      if (answer.ok)
                        toast(
                          saidOf(answer.delivery),
                          answer.delivery.state === "sent" ? undefined : "danger",
                        );
                      return answer;
                    })
                  }
                  className={QUIET}
                >
                  {busy === hook.id ? t("Probando…") : t("Probar")}
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void send(`${hook.id} state`, () =>
                      hookSet({ data: { id: hook.id, what: hook.state === "on" ? "off" : "on" } }),
                    )
                  }
                  className={QUIET}
                >
                  {hook.state === "on" ? t("Apagar") : t("Encender")}
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => setEditing(hook)}
                  aria-label={t("Editar {0}", { 0: hook.name })}
                  className={QUIET}
                >
                  <Pencil className="size-4" />
                </button>
              </div>
              {hook.state === "paused" ? (
                <p role="status" className="flex items-start gap-2 text-danger">
                  <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  {t(hook.reason)}
                </p>
              ) : null}
              <Deliveries hook={hook} />
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <HookDialog
          hook={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(made) => {
            setEditing(null);
            setSecret(made ?? "");
            void load();
          }}
          onRemove={() => {
            setRemoving(editing === "new" ? null : editing);
            setEditing(null);
          }}
        />
      ) : null}
      {secret ? <SecretShown secret={secret} onClose={() => setSecret("")} /> : null}
      {removing ? (
        <Sure
          title={t("¿Eliminar el webhook {0}?", { 0: removing.name })}
          text={t("Las reglas que lo usan dejarán de poder hacer lo suyo hasta que se cambien.")}
          action={t("Eliminar")}
          onClose={() => setRemoving(null)}
          onYes={async () => {
            await send(removing.id, () => hookSet({ data: { id: removing.id, what: "remove" } }));
            setRemoving(null);
          }}
        />
      ) : null}
    </section>
  );
}

function Deliveries({ hook }: { hook: HookListed }) {
  const [list, setList] = useState<DeliveryListed[] | null>(null);
  const [error, setError] = useState("");
  const load = async () => {
    const answer = await hookDeliveries({ data: { id: hook.id } }).catch(() => null);
    if (answer?.ok) setList(answer.deliveries);
    setError(answer?.ok ? "" : failed(answer).error);
  };
  return (
    <details onToggle={(event) => event.currentTarget.open && void load()}>
      <summary className="min-h-11 cursor-pointer content-center text-muted hover:text-fg">
        {hook.waiting
          ? t("Entregas ({0} esperando)", { 0: hook.waiting })
          : t("Entregas de los últimos 30 días")}
      </summary>
      <Alert text={error} />
      {list?.length === 0 ? <p className="text-muted">{t("Todavía nada.")}</p> : null}
      <ul className="divide-y divide-line">
        {list?.map((one) => (
          <li key={one.id} className="flex flex-wrap items-center gap-x-3 py-1">
            <span className="text-xs text-muted">{showTime(one.at)}</span>
            <span className="font-mono text-xs">{one.project ?? t("Prueba")}</span>
            <span className={`flex-1 ${one.state === "failed" ? "text-danger" : ""}`}>
              {saidOf(one)}
            </span>
            {one.state === "failed" ? (
              <button
                type="button"
                onClick={async () => {
                  const answer = await hookAgain({ data: { id: one.id } }).catch(() => null);
                  if (!answer?.ok) toast(t(failed(answer).error), "danger");
                  void load();
                }}
                className={QUIET}
              >
                {t("Enviar otra vez")}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

function HookDialog({
  hook,
  onClose,
  onSaved,
  onRemove,
}: {
  hook: HookListed | null;
  onClose: () => void;
  onSaved: (secret: string | null) => void;
  onRemove: () => void;
}) {
  const [name, setName] = useState(hook?.name ?? "");
  const [url, setUrl] = useState("");
  const [allowPrivate, setPrivate] = useState(hook?.allowPrivate ?? false);
  const [ca, setCa] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const answer = await hookSave({
      data: {
        name,
        url,
        allowPrivate,
        caPem: ca,
        ...(hook ? { id: hook.id, version: hook.version } : {}),
      },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onSaved(answer.secret);
    else setError(failed(answer).error);
  };
  const renew = async () => {
    setBusy(true);
    const answer = await hookSet({ data: { id: hook!.id, what: "secret" } }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onSaved(answer.secret);
    else setError(failed(answer).error);
  };
  return (
    <Modal title={hook ? t("Editar webhook") : t("Nuevo webhook")} onClose={onClose} keepOpen>
      <form data-ui="hook-form" onSubmit={(event) => void save(event)} className="grid gap-4">
        <Labeled label={t("Nombre")}>
          <input
            autoFocus
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <Labeled
          label={
            hook ? t("Dirección nueva (vacío: la que tiene, {0})", { 0: hook.url }) : t("Dirección")
          }
        >
          <input
            type="url"
            inputMode="url"
            autoComplete="off"
            maxLength={1000}
            placeholder="https://"
            required={!hook}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <Check
          label={t("Está en la red del servidor")}
          hint={t("Permite direcciones privadas, como 192.168.x.x.")}
          checked={allowPrivate}
          onChange={setPrivate}
        />
        <Labeled
          label={
            hook?.hasCa
              ? t("Certificado de la autoridad (ya hay uno; escribe para cambiarlo)")
              : t("Certificado de la autoridad (opcional, si no es de una pública)")
          }
        >
          <textarea
            rows={3}
            spellCheck={false}
            placeholder="-----BEGIN CERTIFICATE-----"
            value={ca ?? ""}
            onChange={(event) => setCa(event.target.value)}
            className={`${AREA} font-mono text-xs`}
          />
        </Labeled>
        <Alert text={error} />
        <Actions>
          {hook ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={onRemove}
                className="mr-auto min-h-11 rounded-md px-3 text-sm text-danger hover:bg-elevated"
              >
                {t("Eliminar")}
              </button>
              <button type="button" disabled={busy} onClick={() => void renew()} className={QUIET}>
                {t("Cambiar el secreto")}
              </button>
            </>
          ) : null}
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !name.trim()} className={PRIMARY}>
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

function SecretShown({ secret, onClose }: { secret: string; onClose: () => void }) {
  return (
    <Modal title={t("El secreto de la firma")} onClose={onClose} keepOpen>
      <div data-ui="hook-secret" className="grid gap-4 text-sm">
        <p>
          {t(
            "Cópialo en el otro lado: con él se comprueba que un aviso es de aquí. No se vuelve a mostrar.",
          )}
        </p>
        <code className="rounded-md bg-inset p-3 text-xs [overflow-wrap:anywhere]">{secret}</code>
        <Actions>
          <button
            type="button"
            onClick={() =>
              void copyText(secret).then((done) =>
                toast(done ? t("Copiado") : t("No se pudo copiar.")),
              )
            }
            className={PLAIN}
          >
            {t("Copiar")}
          </button>
          <button type="button" onClick={onClose} className={PRIMARY}>
            {t("Ya lo he copiado")}
          </button>
        </Actions>
      </div>
    </Modal>
  );
}
