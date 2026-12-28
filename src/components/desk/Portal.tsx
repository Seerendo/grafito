import { useEffect, useRef, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PRIMARY } from "@/app/projects/look";
import { Labeled } from "@/components/projects/parts";
import { FieldInput } from "@/components/projects/work/CustomFields";
import { nameOf, shownFields, type FieldValues, type Problem } from "@/domain/projects/fields";
import { portalAsk, portalOpen } from "@/server/desk-portal.functions";
import { FAILED, Page, Waiting } from "./Page";

type View = Extract<Awaited<ReturnType<typeof portalOpen>>, { ok: true }>;
/** None of its fields is of people: those of an institution are not for who has no account. */
const NOBODY = { people: [], teams: [], me: "" };

/** The form of a queue of the service desk. */
export function Portal({ slug }: { slug: string }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void portalOpen({ data: { slug } })
      .catch(() => null)
      .then((answer) => {
        if (answer?.ok) setView(answer);
        else setError(answer?.error ?? FAILED);
      });
  }, [slug]);
  return view ? <Ask slug={slug} view={view} /> : <Waiting error={error} />;
}

function Ask({ slug, view }: { slug: string; view: View }) {
  const [draft, setDraft] = useState({ name: "", email: "", title: "", description: "" });
  const [fields, setFields] = useState<FieldValues>({});
  const [problems, setProblems] = useState<Problem[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const done = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${view.name} · Grafito`;
  }, [view.name]);
  useEffect(() => {
    if (sent) done.current?.focus();
  }, [sent]);

  const said = (field: string) => {
    const found = problems.find((one) => one.field === field);
    return found ? t(found.message, found.vars) : "";
  };
  const put = (key: keyof typeof draft) => (event: { target: { value: string } }) => {
    setDraft({ ...draft, [key]: event.target.value });
    setProblems(problems.filter((one) => one.field !== key));
  };
  const shown = shownFields(view.form, { columns: {}, fields });
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    // Of a field that is no longer shown, what was written does not go.
    const asked = new Set(shown.map((item) => item.field.id));
    const kept = Object.fromEntries(Object.entries(fields).filter(([id]) => asked.has(id)));
    const answer = await portalAsk({ data: { slug, ...draft, fields: kept } }).catch(() => null);
    setBusy(false);
    if (answer?.ok) return setSent(true);
    setError(t(answer?.error ?? FAILED));
    setProblems(answer?.fields ?? []);
  };

  if (sent)
    return (
      <Page name={view.name}>
        <h1 ref={done} tabIndex={-1} className="font-serif text-3xl outline-none">
          {t("Mira tu correo")}
        </h1>
        <p>
          {t(
            "Te hemos enviado un enlace a {0} para confirmar la solicitud. Hasta que lo abras no la recibimos. Vale 24 horas.",
            { 0: draft.email },
          )}
        </p>
      </Page>
    );
  return (
    <Page name={view.name}>
      <div className="grid gap-2">
        <h1 className="font-serif text-3xl [overflow-wrap:anywhere]">{view.name}</h1>
        {view.intro ? (
          <p className="whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">{view.intro}</p>
        ) : null}
      </div>
      <form onSubmit={(event) => void send(event)} className="grid gap-4">
        <Labeled label={t("Tu nombre")}>
          <input
            value={draft.name}
            onChange={put("name")}
            autoComplete="name"
            maxLength={120}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Tu correo")}>
          <input
            type="email"
            required
            value={draft.email}
            onChange={put("email")}
            autoComplete="email"
            maxLength={254}
            aria-invalid={said("email") ? true : undefined}
            className={FIELD}
          />
          <Said text={said("email")} />
        </Labeled>
        <Labeled label={t("Asunto")}>
          <input
            required
            value={draft.title}
            onChange={put("title")}
            maxLength={300}
            aria-invalid={said("title") ? true : undefined}
            className={FIELD}
          />
          <Said text={said("title")} />
        </Labeled>
        <Labeled label={t("Cuéntanos qué necesitas")}>
          <textarea
            value={draft.description}
            onChange={put("description")}
            maxLength={20_000}
            rows={6}
            className={AREA}
          />
        </Labeled>
        {shown.map(({ field, required }) => (
          <FieldInput
            key={field.id}
            field={field}
            label={required ? t("{0} (obligatorio)", { 0: field.name }) : field.name}
            value={fields[field.id] ?? null}
            onChange={(value) => {
              const next = { ...fields };
              if (value === null) delete next[field.id];
              else next[field.id] = value;
              setFields(next);
              setProblems(problems.filter((one) => one.field !== nameOf(field.id)));
            }}
            lists={NOBODY}
            error={said(nameOf(field.id))}
          />
        ))}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <button type="submit" disabled={busy} className={`${PRIMARY} justify-self-start`}>
          {busy ? t("Enviando…") : t("Enviar la solicitud")}
        </button>
        <p className="text-xs text-muted">
          {t(
            "Tu nombre y tu correo se guardan con la solicitud, solo para atenderla. Puedes pedir que se borren.",
          )}
        </p>
      </form>
    </Page>
  );
}

const Said = ({ text }: { text: string }) =>
  text ? (
    <span role="alert" className="text-xs text-danger">
      {text}
    </span>
  ) : null;
