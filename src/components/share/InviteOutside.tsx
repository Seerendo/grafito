import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import type { Outcome } from "@/server/federation/hub";
import type { InvitePlace, ShownInvitation } from "@/server/federation/invitations";

type Outside = { places: InvitePlace[]; invitations: ShownInvitation[] };

const FIELD = "h-11 w-full rounded-md border border-line bg-inset px-3 text-sm";

/**
 * Inviting somebody of another instance who has never been here, by the user they have there, to
 * talk or to see a calendar. Nobody says whether it exists. Whoever came already is in the list
 * of people. `read` and the rest are of the server, and always the same ones.
 */
export function InviteOutside({
  title,
  note,
  noRole,
  read,
  send: invite,
  takeBack,
  children,
}: {
  title: string;
  note: string;
  /** When the people of `{0}` may not use that here. */
  noRole: string;
  read: () => Promise<Outside>;
  send: (to: { instanceId: string; login: string }) => Promise<Outcome>;
  takeBack: (id: string) => Promise<Outcome>;
  /** One more field. */
  children?: ReactNode;
}) {
  const [outside, setOutside] = useState<Outside | null>(null);
  const [chosen, setChosen] = useState("");
  const [login, setLogin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(
    () =>
      read()
        .then(setOutside)
        .catch(() => undefined),
    [read],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (!outside || (!outside.places.length && !outside.invitations.length)) return null;
  const ready = outside.places.filter((place) => place.state === "ready");
  const instanceId = chosen || (ready.length === 1 ? ready[0]!.id : "");

  const run = async (action: () => Promise<Outcome>) => {
    setBusy(true);
    setError("");
    const answer = await action().catch(() => null);
    setBusy(false);
    if (!answer?.ok) setError(answer?.error ?? "No se pudo completar.");
    await load();
    return answer?.ok === true;
  };
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!instanceId) return setError("Elige su instancia.");
    if (!(await run(() => invite({ instanceId, login })))) return;
    setLogin("");
    toast(t("Invitación enviada."));
  };
  return (
    <section data-ui="invite-outside" className="mt-4 space-y-2 border-t border-line pt-3">
      <h3 className="text-sm font-medium">{title}</h3>
      {ready.length ? (
        <form onSubmit={(event) => void send(event)} className="space-y-2">
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-36 flex-1 flex-col gap-1 text-xs text-muted">
              {t("Instancia")}
              <select
                name="invite-instance"
                value={instanceId}
                onChange={(event) => setChosen(event.target.value)}
                className={FIELD}
              >
                {ready.length > 1 ? <option value="">{t("Elegir…")}</option> : null}
                {ready.map((place) => (
                  <option key={place.id} value={place.id}>
                    {place.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-36 flex-1 flex-col gap-1 text-xs text-muted">
              {t("Su usuario allí")}
              <input
                name="invite-login"
                value={login}
                maxLength={80}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(event) => setLogin(event.target.value)}
                className={FIELD}
              />
            </label>
            {children}
            <button
              type="submit"
              disabled={busy || !login.trim()}
              className="h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated disabled:opacity-60"
            >
              {t("Invitar")}
            </button>
          </div>
          <p className="text-xs text-muted">{note}</p>
        </form>
      ) : null}
      {outside.places
        .filter((place) => place.state !== "ready")
        .map((place) => (
          <p key={place.id} className="text-xs text-muted">
            {place.state === "update"
              ? t("{0} tiene que actualizar Grafito para recibir invitaciones.", { 0: place.name })
              : t(noRole, { 0: place.name })}
          </p>
        ))}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      {outside.invitations.length ? (
        <ul className="rounded-md border border-line text-sm">
          {outside.invitations.map((one) => (
            <li
              key={one.id}
              data-invitation={one.state}
              className="flex min-h-11 items-center gap-3 border-b border-line px-3 last:border-b-0"
            >
              <span className="min-w-0 flex-1 break-words">
                {one.login} · {one.instance}
                <span className="block text-xs text-muted">
                  {one.state === "sent" ? t("Enviado") : t("Terminó sin que nadie lo recogiera")}
                </span>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => takeBack(one.id))}
                className={`min-h-11 shrink-0 text-xs disabled:opacity-60 ${one.state === "sent" ? "text-danger" : "text-muted"}`}
              >
                {one.state === "sent" ? t("Retirar") : t("Quitar")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
