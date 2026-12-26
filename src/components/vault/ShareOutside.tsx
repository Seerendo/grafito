import { useEffect, useState, type KeyboardEvent } from "react";
import { t } from "@/app/i18n";
import { OFFERS_AT_ONCE, offerLogin } from "@/domain/federation/offers";
import type { shareOutside } from "@/server/share.functions";

export type Outside = Awaited<ReturnType<typeof shareOutside>>;
export type Invited = { instanceId: string; login: string };

const FIELD = "h-11 w-full rounded-md border border-line bg-inset px-3 text-sm";

/**
 * Somebody of another instance who has never been here: the user they have there is written, and
 * nobody says whether it exists. `invited` go when the share is saved, and so does one that is
 * written and was not added (`onWriting`).
 */
export function ShareOutside({
  outside,
  invited,
  busy,
  onInvite,
  onWriting,
  onWithdraw,
}: {
  outside: Outside;
  invited: Invited[];
  busy: boolean;
  onInvite: (next: Invited[]) => void;
  onWriting: (one: Invited | null) => void;
  onWithdraw: (offerId: string) => void;
}) {
  const ready = outside.places.filter((place) => place.ready);
  const [chosen, setChosen] = useState("");
  const [login, setLogin] = useState("");
  const [error, setError] = useState("");
  const instanceId = chosen || (ready.length === 1 ? ready[0]!.id : "");
  const written = offerLogin(login);
  useEffect(
    () => onWriting(instanceId && written ? { instanceId, login: written } : null),
    [instanceId, written, onWriting],
  );
  if (!outside.places.length && !outside.offers.length) return null;
  const agents = outside.places.filter((place) => place.agents);
  const nameOf = (id: string) => outside.places.find((place) => place.id === id)?.name ?? "";
  const add = () => {
    if (!instanceId || !written) {
      setError(
        instanceId ? "Escribe el usuario que tiene en su instancia." : "Elige su instancia.",
      );
      return;
    }
    setError("");
    setLogin("");
    if (!invited.some((one) => one.instanceId === instanceId && one.login === written))
      onInvite([...invited, { instanceId, login: written }]);
  };
  const row = "flex min-h-11 items-center gap-3 border-b border-line px-3 last:border-b-0";
  return (
    <fieldset data-ui="share-outside" className="space-y-2 border-t border-line pt-3">
      <legend className="sr-only">{t("Alguien de otra instancia")}</legend>
      <p aria-hidden className="text-sm font-medium">
        {t("Alguien de otra instancia")}
      </p>
      {ready.length ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-muted">
            {t("Instancia")}
            <select
              name="outside-instance"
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
          <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-muted">
            {t("Su usuario allí")}
            <input
              name="outside-login"
              value={login}
              maxLength={80}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(event) => setLogin(event.target.value)}
              onKeyDown={(event: KeyboardEvent) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                add();
              }}
              className={FIELD}
            />
          </label>
          <button
            type="button"
            disabled={invited.length >= OFFERS_AT_ONCE}
            onClick={add}
            className="h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated disabled:opacity-60"
          >
            {t("Añadir")}
          </button>
        </div>
      ) : null}
      {outside.places
        .filter((place) => !place.ready)
        .map((place) => (
          <p key={place.id} className="text-xs text-muted">
            {t("{0} tiene que actualizar Grafito para recibir lo que se comparta.", {
              0: place.name,
            })}
          </p>
        ))}
      {agents.length ? (
        <p data-ui="share-agents" className="text-xs text-muted">
          {t("Puede leerlo con un asistente (MCP) la gente de: {0}.", {
            0: agents.map((place) => place.name).join(", "),
          })}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      {invited.length || outside.offers.length ? (
        <ul className="rounded-md border border-line text-sm">
          {invited.map((one) => (
            <li key={one.instanceId + one.login} className={row}>
              <span className="min-w-0 flex-1 break-words">
                {one.login} · {nameOf(one.instanceId)}
              </span>
              <button
                type="button"
                onClick={() => onInvite(invited.filter((other) => other !== one))}
                className="min-h-11 shrink-0 text-xs text-muted hover:text-fg"
              >
                {t("Quitar")}
              </button>
            </li>
          ))}
          {outside.offers.map((offer) => (
            <li key={offer.id} data-offer={offer.state} className={row}>
              <span className="min-w-0 flex-1 break-words">
                {offer.login} · {offer.instance}
                <span className="block text-xs text-muted">
                  {offer.state === "sent" ? t("Enviado") : t("Terminó sin que nadie lo recogiera")}
                </span>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => onWithdraw(offer.id)}
                className={`min-h-11 shrink-0 text-xs disabled:opacity-60 ${offer.state === "sent" ? "text-danger" : "text-muted"}`}
              >
                {offer.state === "sent" ? t("Retirar") : t("Quitar")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {invited.length || written ? (
        <p className="text-xs text-muted">
          {t(
            "Se envía al guardar. Verás su nombre cuando lo abra; si ese usuario no existe, nadie te lo dirá.",
          )}
        </p>
      ) : null}
    </fieldset>
  );
}
