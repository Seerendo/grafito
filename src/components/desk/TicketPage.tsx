import { useCallback, useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, PRIMARY, showTime } from "@/app/projects/look";
import { categoryName } from "@/app/projects/setup";
import { Labeled } from "@/components/projects/parts";
import { portalAnswer, portalRate, portalTicket } from "@/server/desk-portal.functions";
import type { PublicTicket } from "@/server/desk/portal";
import { FAILED, Page, Waiting } from "./Page";

/** One request by its link, for who asked: what was said to them, and a place to answer. */
export function TicketPage({ token }: { token: string }) {
  const [ticket, setTicket] = useState<PublicTicket | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const answer = await portalTicket({ data: { token } }).catch(() => null);
    if (answer?.ok) setTicket(answer.ticket);
    else setError(answer?.error ?? FAILED);
  }, [token]);
  useEffect(() => void load(), [load]);
  if (!ticket) return <Waiting error={error} />;
  return (
    <Page name={ticket.queue}>
      <header className="grid gap-1">
        <p className="text-sm text-muted">
          {[ticket.ref, categoryName(ticket.category), showTime(ticket.openedAt)].join(" · ")}
        </p>
        <h1 className="font-serif text-3xl [overflow-wrap:anywhere]">{ticket.title}</h1>
      </header>
      {ticket.closed ? <Rate token={token} rated={ticket.rated} onDone={load} /> : null}
      <section aria-label={t("Conversación")} className="grid gap-3">
        {ticket.comments.length ? (
          <ol className="grid gap-3">
            {ticket.comments.map((one) => (
              <li
                key={one.id}
                className={`grid gap-1 rounded-xl border border-line p-4 ${one.theirs ? "bg-bg" : "bg-surface"}`}
              >
                <p className="text-xs text-muted">
                  <span className="font-medium text-fg">{one.theirs ? t("Tú") : one.author}</span>
                  {" · "}
                  {showTime(one.at)}
                </p>
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{one.body}</p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-muted">
            {t("Todavía no te hemos respondido. Te avisaremos por correo.")}
          </p>
        )}
      </section>
      {ticket.open ? <Answer token={token} onDone={load} /> : null}
    </Page>
  );
}

function Answer({ token, onDone }: { token: string; onDone: () => Promise<void> }) {
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !body.trim()) return;
    setBusy(true);
    const answer = await portalAnswer({ data: { token, body } }).catch(() => null);
    setBusy(false);
    setError(answer?.ok ? "" : t(answer?.error ?? FAILED));
    if (!answer?.ok) return;
    setBody("");
    await onDone();
  };
  return (
    <form onSubmit={(event) => void send(event)} className="grid gap-3">
      <Labeled label={t("Escribe una respuesta")}>
        <textarea
          value={body}
          onChange={(event) => setBody(event.target.value)}
          maxLength={20_000}
          rows={4}
          className={AREA}
        />
      </Labeled>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={busy || !body.trim()}
        className={`${PRIMARY} justify-self-start`}
      >
        {t("Responder")}
      </button>
    </form>
  );
}

const MARKS = ["Muy mal", "Mal", "Regular", "Bien", "Muy bien"];

function Rate({
  token,
  rated,
  onDone,
}: {
  token: string;
  rated: boolean;
  onDone: () => Promise<void>;
}) {
  const [rating, setRating] = useState(0);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  if (rated)
    return (
      <p role="status" className="rounded-xl border border-line bg-surface p-4">
        {t("Gracias por decirnos qué tal fue.")}
      </p>
    );
  const send = async (event: FormEvent) => {
    event.preventDefault();
    const answer = await portalRate({ data: { token, rating, note } }).catch(() => null);
    setError(answer?.ok ? "" : t(answer?.error ?? FAILED));
    if (answer?.ok) await onDone();
  };
  return (
    <form
      onSubmit={(event) => void send(event)}
      className="grid gap-3 rounded-xl border border-line bg-surface p-4"
    >
      <fieldset className="grid gap-2">
        <legend className="mb-2 font-medium">{t("¿Qué tal te atendimos?")}</legend>
        <div className="flex flex-wrap gap-2">
          {MARKS.map((name, at) => (
            <label
              key={name}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-line px-3 text-sm has-checked:border-fg"
            >
              <input
                type="radio"
                name="rating"
                value={at + 1}
                checked={rating === at + 1}
                onChange={() => setRating(at + 1)}
              />
              {t(name)}
            </label>
          ))}
        </div>
      </fieldset>
      <Labeled label={t("Algo más que quieras decir")}>
        <textarea
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={2000}
          rows={2}
          className={AREA}
        />
      </Labeled>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={!rating} className={`${PRIMARY} justify-self-start`}>
        {t("Enviar")}
      </button>
    </form>
  );
}
