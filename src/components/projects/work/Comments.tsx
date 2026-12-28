import { useId, useRef, useState, type KeyboardEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, PLAIN, PRIMARY, showTime } from "@/app/projects/look";
import { tried, useSecretCheck } from "@/app/projects/work";
import { Sure } from "@/components/chat/Sure";
import { packageComment, packageCommentSet } from "@/server/packages.functions";
import type { Ticket } from "@/server/desk/tickets";
import type { PackageComment, ReadPackage } from "@/server/projects/package-parts";
import { Prose, Section } from "./PackageParts";

type Person = { id: string; name: string };

/** The conversation of a package: comments and their answers, one level deep. */
export function Comments({
  pkg,
  me,
  people,
  ticket,
  onChange,
}: {
  pkg: ReadPackage;
  me: string;
  people: Person[];
  /** In a ticket, whoever asked may be answered too. */
  ticket: Ticket | null;
  onChange: () => void;
}) {
  const [replying, setReplying] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<PackageComment | null>(null);
  const secret = useSecretCheck();
  const here = new Set(pkg.comments.map((comment) => comment.id));
  // An answer whose first comment is no longer read goes as a first one.
  const firsts = pkg.comments.filter((one) => !one.replyTo || !here.has(one.replyTo));
  const answers = (id: string) => pkg.comments.filter((one) => one.replyTo === id);

  const send = async (body: string, mentions: string[], replyTo: string | null, open: boolean) => {
    if (!(await secret.check([body], "send"))) return false;
    const done = await tried(
      packageComment({ data: { id: pkg.id, body, replyTo, mentions, public: open } }),
    );
    if (done) onChange();
    return done;
  };
  const set = async (partId: string, body: string | null) => {
    if (body !== null && !(await secret.check([body], "send"))) return false;
    const done = await tried(packageCommentSet({ data: { id: pkg.id, partId, body } }));
    if (done) onChange();
    return done;
  };
  const one = (comment: PackageComment) => {
    const own = comment.authorId === me;
    const live = pkg.may.comment && !comment.deleted;
    return (
      <article key={comment.id} data-comment={comment.id} className="grid gap-1 text-sm">
        <header className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">
            {comment.requester
              ? ticket?.requester || ticket?.email || t("Solicitante")
              : comment.authorName || t("Alguien")}
          </span>
          {comment.public ? (
            <span className="rounded-full bg-elevated px-2 py-0.5 text-xs">
              {comment.requester ? t("Quien lo pide") : t("Pública")}
            </span>
          ) : null}
          <time className="text-xs text-muted">{showTime(comment.at)}</time>
          {comment.edited && !comment.deleted ? (
            <span className="text-xs text-muted">{t("editado")}</span>
          ) : null}
        </header>
        {comment.deleted ? (
          <p className="text-muted italic">{t("Comentario eliminado")}</p>
        ) : editing === comment.id ? (
          <Writer
            initial={comment.body}
            people={people}
            action={t("Guardar")}
            onCancel={() => setEditing(null)}
            onSend={async (body) => {
              const done = await set(comment.id, body);
              if (done) setEditing(null);
              return done;
            }}
          />
        ) : (
          <Prose source={comment.body} title={t("Comentario")} />
        )}
        {live && editing !== comment.id ? (
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => setReplying(comment.replyTo ?? comment.id)}
              className="h-11 rounded-md px-3 text-muted hover:bg-elevated hover:text-fg"
            >
              {t("Responder")}
            </button>
            {own ? (
              <button
                type="button"
                onClick={() => setEditing(comment.id)}
                className="h-11 rounded-md px-3 text-muted hover:bg-elevated hover:text-fg"
              >
                {t("Editar")}
              </button>
            ) : null}
            {own || pkg.may.manage ? (
              <button
                type="button"
                onClick={() => setRemoving(comment)}
                className="h-11 rounded-md px-3 text-muted hover:bg-elevated hover:text-danger"
              >
                {t("Eliminar")}
              </button>
            ) : null}
          </div>
        ) : null}
      </article>
    );
  };
  return (
    <Section title={t("Comentarios")}>
      <div data-ui="work-comments" className="grid gap-4">
        {firsts.length ? (
          <ol className="grid gap-4">
            {firsts.map((first) => (
              <li key={first.id} className="grid gap-3 border-l-2 border-line pl-4">
                {one(first)}
                {answers(first.id).length || replying === first.id ? (
                  <ol className="grid gap-3 border-l-2 border-line pl-4">
                    {answers(first.id).map((answer) => (
                      <li key={answer.id}>{one(answer)}</li>
                    ))}
                    {replying === first.id ? (
                      <li>
                        <Writer
                          people={people}
                          action={t("Responder")}
                          autoFocus
                          ticket={ticket}
                          onCancel={() => setReplying(null)}
                          onSend={async (body, mentions, open) => {
                            const done = await send(body, mentions, first.id, open);
                            if (done) setReplying(null);
                            return done;
                          }}
                        />
                      </li>
                    ) : null}
                  </ol>
                ) : null}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-muted">{t("Todavía no hay comentarios.")}</p>
        )}
        {pkg.may.comment ? (
          <Writer
            people={people}
            action={t("Comentar")}
            ticket={ticket}
            onSend={(body, mentions, open) => send(body, mentions, null, open)}
          />
        ) : null}
      </div>
      {removing ? (
        <Sure
          title={t("Eliminar el comentario")}
          text={t("Se borra lo que decía; queda que hubo un comentario.")}
          action={t("Eliminar")}
          onClose={() => setRemoving(null)}
          onYes={async () => {
            await set(removing.id, null);
            setRemoving(null);
          }}
        />
      ) : null}
      {secret.element}
    </Section>
  );
}

/** Writing a comment: «@» offers the people of the project, and Ctrl+Enter sends it. */
function Writer({
  initial = "",
  people,
  action,
  autoFocus = false,
  ticket = null,
  onSend,
  onCancel,
}: {
  initial?: string;
  people: Person[];
  action: string;
  autoFocus?: boolean;
  /** With one, it may be for whoever asked: it is of the team until that is chosen. */
  ticket?: Ticket | null;
  onSend: (body: string, mentions: string[], open: boolean) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(initial);
  const [named, setNamed] = useState<Person[]>([]);
  /** Where the «@» being written is, and what follows it. */
  const [asking, setAsking] = useState<{ at: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const [outside, setOutside] = useState(false);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const list = useId();
  const help = useId();
  const group = useId();
  const matches = asking
    ? people.filter((one) => one.name.toLowerCase().includes(asking.query)).slice(0, 6)
    : [];
  const open = matches.length > 0;

  const look = (value: string, caret: number) => {
    const typed = /(?:^|\s)@([^\s@]{0,40})$/.exec(value.slice(0, caret));
    setAsking(typed ? { at: caret - typed[1]!.length - 1, query: typed[1]!.toLowerCase() } : null);
    setActive(0);
  };
  const pick = (person: Person) => {
    if (!asking) return;
    const caret = area.current?.selectionStart ?? text.length;
    const put = `@${person.name} `;
    setText(text.slice(0, asking.at) + put + text.slice(caret));
    setNamed((before) => [...before.filter((one) => one.id !== person.id), person]);
    setAsking(null);
    const place = asking.at + put.length;
    requestAnimationFrame(() => area.current?.setSelectionRange(place, place));
  };
  const send = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    const mentions = named.filter((one) => text.includes(`@${one.name}`)).map((one) => one.id);
    const done = await onSend(text, mentions, outside);
    setBusy(false);
    // Whoever has begun another one meanwhile keeps it.
    if (done && !initial && area.current?.value === text) {
      setText("");
      setOutside(false);
      setNamed([]);
    }
  };
  const keys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      return void send();
    }
    if (!open) return;
    const moves: Record<string, () => void> = {
      ArrowDown: () => setActive((active + 1) % matches.length),
      ArrowUp: () => setActive((active - 1 + matches.length) % matches.length),
      Enter: () => pick(matches[active]!),
      Tab: () => pick(matches[active]!),
      Escape: () => setAsking(null),
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    move();
  };
  return (
    <div className="grid gap-2">
      {ticket && !ticket.erased ? (
        <fieldset
          disabled={busy}
          data-ui="comment-for"
          className="flex flex-wrap items-center gap-x-4 text-sm"
        >
          <legend className="sr-only">{t("Para quién es")}</legend>
          {[false, true].map((one) => (
            <label key={String(one)} className="flex min-h-11 cursor-pointer items-center gap-2">
              <input
                type="radio"
                name={group}
                checked={outside === one}
                onChange={() => setOutside(one)}
                className="size-4"
              />
              {one
                ? t("Pública: la lee {0}", { 0: ticket.requester || ticket.email })
                : t("Interna: solo el proyecto")}
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="relative">
        <textarea
          ref={area}
          value={text}
          autoFocus={autoFocus}
          maxLength={50_000}
          aria-label={action}
          aria-describedby={help}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={list}
          aria-activedescendant={open ? `${list}-${active}` : undefined}
          onChange={(event) => {
            setText(event.target.value);
            look(event.target.value, event.target.selectionStart);
          }}
          onKeyDown={keys}
          onBlur={() => setAsking(null)}
          className={`${AREA} ${outside ? "border-accent" : ""}`}
        />
        <ul
          id={list}
          role="listbox"
          aria-label={t("Personas del proyecto")}
          hidden={!open}
          className="absolute inset-x-0 top-full z-10 mt-1 max-h-64 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-2xl"
        >
          {matches.map((person, index) => (
            <li
              key={person.id}
              id={`${list}-${index}`}
              role="option"
              aria-selected={index === active}
              // Before the field loses its focus, which would close the list.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(person)}
              className={`flex h-11 cursor-pointer items-center rounded-md px-3 text-sm ${index === active ? "bg-elevated" : ""}`}
            >
              {person.name}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span id={help} className="mr-auto text-xs text-muted">
          {t("Ctrl+Intro para enviar. Con @ mencionas a alguien.")}
        </span>
        {onCancel ? (
          <button type="button" onClick={onCancel} className={PLAIN}>
            {t("Cancelar")}
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy || !text.trim()}
          onClick={() => void send()}
          className={PRIMARY}
        >
          {action}
        </button>
      </div>
    </div>
  );
}
