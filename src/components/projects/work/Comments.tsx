import { FileText, Lock, MoreHorizontal, Paperclip, SquareCheck, User, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { uploadVaultFile } from "@/app/files";
import { t } from "@/app/i18n";
import { giveFormat } from "@/app/projects/give-format";
import { fileLink, isPicture, openItem } from "@/app/projects/items";
import { PLAIN, PRIMARY, showTime } from "@/app/projects/look";
import { tried, useSecretCheck } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Avatar } from "@/components/chat/Avatar";
import { Sure } from "@/components/chat/Sure";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { VaultPicker } from "@/components/vault/VaultPicker";
import type { Format } from "@/domain/projects/format";
import { isSmallText } from "@/domain/projects/secrets";
import { formatBytes } from "@/domain/space";
import type { Ticket } from "@/server/desk/tickets";
import {
  packageComment,
  packageCommentSet,
  packageDocuments,
  packagesFind,
} from "@/server/packages.functions";
import type { PackageComment, ReadPackage } from "@/server/projects/package-parts";
import type { ListedPackage } from "@/server/projects/packages";
import { Prose } from "./PackageParts";
import { WriterBar } from "./WriterBar";

const KEYS: Record<string, Format> = { b: "bold", i: "italic", e: "code", k: "link" };
/** Words of a conversation, not a page of a document. */
const SAID =
  "[&_[data-ui=markdown]]:p-0 [&_[data-ui=markdown]]:font-sans [&_[data-ui=markdown]>:first-child]:mt-0 [&_[data-ui=markdown]>:last-child]:mb-0";
type Person = { id: string; name: string };
/** Something that happened, by its time. */
export type Happened = { key: string; at: number; element: ReactNode };
type Cited = { kind: "document" | "portfolio"; id: string; shareId: string | null; title: string };
/** What is sent: a text, who it names, and what goes with it. */
type Said = { body: string; mentions: string[]; open: boolean; files: File[]; documents: Cited[] };
/** What «@» offers. */
type Offer = { key: string; name: string; hint: string; icon: typeof User; pick: () => void };

/** The conversation of a package: comments and their answers, one level deep. */
export function Comments({
  pkg,
  me,
  people,
  ticket,
  pass,
  among,
  more,
  says,
  newest,
  onChange,
}: {
  pkg: ReadPackage;
  me: string;
  people: Person[];
  /** In a ticket, whoever asked may be answered too. */
  ticket: Ticket | null;
  /** Opens the files of the package. */
  pass: string;
  /** What else happened, to be seen among the comments by its time. */
  among: Happened[];
  /** There is more of that before this moment: comments older than it wait for it. */
  more: number | null;
  /** What is said is seen, and not only what changed. */
  says: boolean;
  /** Where the latest is: at the end, beside where one writes, or the first. */
  newest: "last" | "first";
  onChange: () => void;
}) {
  const [replying, setReplying] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<PackageComment | null>(null);
  const menu = useContextMenu();
  const secret = useSecretCheck();
  const up = useRef(new Map<File, string>());
  const here = new Set(pkg.comments.map((comment) => comment.id));
  // An answer whose first comment is no longer read goes as a first one.
  const firsts = pkg.comments.filter((one) => !one.replyTo || !here.has(one.replyTo));
  const answers = (id: string) => pkg.comments.filter((one) => one.replyTo === id);

  const send = async (said: Said, replyTo: string | null) => {
    const { body, mentions, open, files, documents } = said;
    if (!(await secret.check([body], "send"))) return false;
    const sent: string[] = [];
    for (const file of files) {
      const text = isSmallText(file) ? await file.text().catch(() => "") : "";
      if (text && !(await secret.check([text], "upload"))) return false;
      try {
        const work = { packageId: pkg.id, evidence: false, talk: true };
        // Tried again after a failure, what went up already does not go twice.
        const known = up.current.get(file);
        const id = known ?? (await uploadVaultFile(file, {}, { work })).work?.id;
        if (!id) throw new Error(t("No se pudo subir."));
        up.current.set(file, id);
        sent.push(id);
      } catch (error) {
        toast(error instanceof Error ? t(error.message) : t("No se pudo subir."), "danger");
        return false;
      }
    }
    const done = await tried(
      packageComment({
        data: {
          id: pkg.id,
          body,
          replyTo,
          mentions,
          public: open,
          files: sent,
          documents: documents.map(({ kind, id, shareId }) => ({ kind, id, shareId })),
        },
      }),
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
    const name = comment.requester
      ? ticket?.requester || ticket?.email || t("Solicitante")
      : comment.authorName || t("Alguien");
    const actions = [
      ...(own ? [{ label: t("Editar"), onClick: () => setEditing(comment.id) }] : []),
      ...(own || pkg.may.manage
        ? [{ label: t("Eliminar"), danger: true, onClick: () => setRemoving(comment) }]
        : []),
    ];
    return (
      <article key={comment.id} data-comment={comment.id} className="text-sm">
        <header className="flex min-h-12 items-center gap-2.5 border-b border-line py-1 pr-1 pl-3">
          <Avatar id={comment.authorId ?? comment.id} name={name} className="size-7 text-[11px]" />
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
            <span className="font-semibold [overflow-wrap:anywhere]">{name}</span>
            {comment.public ? (
              <span className="rounded-full bg-elevated px-2 py-0.5 text-xs">
                {comment.requester ? t("Quien lo pide") : t("Pública")}
              </span>
            ) : null}
            <time className="text-xs text-muted">{showTime(comment.at)}</time>
            {comment.edited && !comment.deleted ? (
              <span className="text-xs text-muted">{t("editado")}</span>
            ) : null}
          </div>
          {live && actions.length && editing !== comment.id ? (
            <button
              type="button"
              aria-haspopup="menu"
              aria-label={t("Acciones del comentario")}
              title={t("Acciones del comentario")}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                menu.openAt(box.right, box.bottom, actions);
              }}
              className="grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
            >
              <MoreHorizontal className="size-4" />
            </button>
          ) : null}
        </header>
        <div className="grid gap-1 px-3 py-2.5">
          {comment.deleted ? (
            <p className="text-muted italic">{t("Comentario eliminado")}</p>
          ) : editing === comment.id ? (
            <Writer
              initial={comment.body}
              people={people}
              action={t("Guardar")}
              onCancel={() => setEditing(null)}
              onSend={async ({ body }) => {
                const done = await set(comment.id, body);
                if (done) setEditing(null);
                return done;
              }}
            />
          ) : (
            <>
              {comment.body ? (
                <div className={SAID}>
                  <Prose source={comment.body} title={t("Comentario")} />
                </div>
              ) : null}
              <Brought pkg={pkg} comment={comment} pass={pass} />
            </>
          )}
        </div>
      </article>
    );
  };
  const thread = (first: PackageComment) => (
    <div className="relative overflow-clip rounded-lg border border-line bg-surface">
      {one(first)}
      {answers(first.id).length || replying === first.id ? (
        <ol className="grid gap-3 border-t border-line p-3 pl-6">
          {answers(first.id).map((answer) => (
            <li key={answer.id} className="overflow-clip rounded-lg border border-line">
              {one(answer)}
            </li>
          ))}
          {replying === first.id ? (
            <li>
              <Writer
                people={people}
                pkg={pkg}
                action={t("Responder")}
                autoFocus
                ticket={ticket}
                onCancel={() => setReplying(null)}
                onSend={async (said) => {
                  const done = await send(said, first.id);
                  if (done) setReplying(null);
                  return done;
                }}
              />
            </li>
          ) : null}
        </ol>
      ) : null}
      {pkg.may.comment && !first.deleted && replying !== first.id ? (
        <button
          type="button"
          onClick={() => setReplying(first.id)}
          className="mb-1.5 ml-1.5 h-10 rounded-md px-2 text-sm text-muted hover:bg-elevated hover:text-fg"
        >
          {t("Responder")}
        </button>
      ) : null}
    </div>
  );
  const all: Happened[] = [
    ...(says ? firsts : [])
      .filter((first) => more === null || first.at >= more)
      .map((first) => ({ key: first.id, at: first.at, element: thread(first) })),
    ...among,
  ].sort((a, b) => (newest === "last" ? a.at - b.at : b.at - a.at));
  return (
    <>
      <div data-ui="work-comments" className="grid gap-4">
        {all.length ? (
          <ol
            data-ui={says ? undefined : "work-history"}
            className="relative grid gap-4 before:absolute before:inset-y-0 before:left-5 before:w-px before:bg-line"
          >
            {all.map((happened) => (
              <li key={happened.key} className="min-w-0">
                {happened.element}
              </li>
            ))}
          </ol>
        ) : says ? (
          <p className="text-sm text-muted">{t("Todavía no hay comentarios.")}</p>
        ) : null}
        {pkg.may.comment ? (
          <div className="sticky bottom-0 z-10 -mx-4 -mb-4 border-t border-line bg-surface px-4 py-3 @3xl:-mx-6 @3xl:px-6">
            <Writer
              foot
              people={people}
              pkg={pkg}
              action={t("Comentar")}
              ticket={ticket}
              onSend={(said) => send(said, null)}
            />
          </div>
        ) : null}
      </div>
      {menu.element}
      {removing ? (
        <Sure
          title={t("Eliminar el comentario")}
          text={t(
            "Se borra lo que decía; queda que hubo un comentario. Sus archivos y documentos siguen en el paquete.",
          )}
          action={t("Eliminar")}
          onClose={() => setRemoving(null)}
          onYes={async () => {
            await set(removing.id, null);
            setRemoving(null);
          }}
        />
      ) : null}
      {secret.element}
    </>
  );
}

/** The files and documents that came with a comment. A picture is seen at once. */
function Brought({
  pkg,
  comment,
  pass,
}: {
  pkg: ReadPackage;
  comment: PackageComment;
  pass: string;
}) {
  const files = pkg.files.filter((file) => comment.files.includes(file.id));
  const documents = pkg.documents.filter((one) => comment.documents.includes(one.id));
  if (!files.length && !documents.length)
    return comment.body ? null : (
      <p className="text-muted">{t("Lo que traía ya no está en el paquete.")}</p>
    );
  const chip =
    "flex min-h-11 max-w-full items-center gap-2 rounded-md border border-line bg-inset px-3 text-left hover:bg-elevated";
  return (
    <ul data-ui="comment-items" className="flex flex-wrap items-start gap-2 pt-1">
      {files.map((file) => {
        const link = fileLink(file, pass);
        const picture = pass && isPicture(file);
        return (
          <li key={file.id} className="max-w-full">
            <a
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("Abrir {0}", { 0: file.name })}
              title={`${file.name} · ${formatBytes(file.size)}`}
              className={
                picture ? "block overflow-hidden rounded-md border border-line bg-inset" : chip
              }
            >
              {picture ? (
                <img
                  src={link}
                  alt={file.name}
                  loading="lazy"
                  decoding="async"
                  className="max-h-56 max-w-full object-contain"
                />
              ) : (
                <>
                  <Paperclip aria-hidden="true" className="size-4 shrink-0 text-muted" />
                  <span className="min-w-0 truncate">{file.name}</span>
                  <span className="shrink-0 text-xs text-muted">{formatBytes(file.size)}</span>
                </>
              )}
            </a>
          </li>
        );
      })}
      {documents.map(({ id, view }) => (
        <li key={id} className="max-w-full">
          {view ? (
            <button type="button" onClick={() => openItem(view)} className={chip}>
              <FileText aria-hidden="true" className="size-4 shrink-0 text-muted" />
              <span className="min-w-0 truncate">{view.title}</span>
            </button>
          ) : (
            <span className="flex min-h-11 items-center gap-2 rounded-md border border-line px-3 text-muted">
              <Lock aria-hidden="true" className="size-4 shrink-0" />
              {t("Documento sin acceso")}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Writing a comment: «@» offers the people of the project, its packages and documents, and
 * Ctrl+Enter sends it. Files are chosen, dropped or pasted.
 */
function Writer({
  initial = "",
  people,
  pkg = null,
  action,
  autoFocus = false,
  foot = false,
  ticket = null,
  onSend,
  onCancel,
}: {
  initial?: string;
  people: Person[];
  /** With it, files and documents may go too. */
  pkg?: ReadPackage | null;
  action: string;
  autoFocus?: boolean;
  /** At the bottom of the window: what it offers opens over it. */
  foot?: boolean;
  /** With one, it may be for whoever asked: it is of the team until that is chosen. */
  ticket?: Ticket | null;
  onSend: (said: Said) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(initial);
  const [named, setNamed] = useState<Person[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [documents, setDocuments] = useState<Cited[]>([]);
  const [picking, setPicking] = useState(false);
  const [over, setOver] = useState(false);
  /** Where the «@» being written is, and what follows it. */
  const [asking, setAsking] = useState<{ at: number; query: string } | null>(null);
  const [found, setFound] = useState<{
    query: string;
    packages: ListedPackage[];
    documents: Cited[];
  } | null>(null);
  const [active, setActive] = useState(0);
  const [outside, setOutside] = useState(false);
  const [busy, setBusy] = useState(false);
  /** What it will look like is seen. */
  const [seeing, setSeeing] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const list = useId();
  const help = useId();
  const group = useId();
  const brings = pkg !== null && !outside;
  const query = asking?.query ?? "";
  const packageId = pkg?.id;
  useEffect(() => {
    if (!packageId || query.length < 2) return;
    let live = true;
    const timer = setTimeout(() => {
      void Promise.all([
        packagesFind({ data: { query, not: packageId } }).catch(() => null),
        packageDocuments({ data: { query } }).catch(() => null),
      ]).then(([packages, documents]) => {
        if (!live) return;
        setFound({
          query,
          packages: packages?.ok ? packages.packages.slice(0, 4) : [],
          documents: documents?.ok
            ? documents.docs.slice(0, 4).map(({ id, shareId, title }) => ({
                kind: "document" as const,
                id,
                shareId,
                title,
              }))
            : [],
        });
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [packageId, query]);

  /** In the place of the «@» and what follows it. */
  const put = (words: string) => {
    if (!asking) return;
    const caret = area.current?.selectionStart ?? text.length;
    setText(text.slice(0, asking.at) + words + text.slice(caret));
    setAsking(null);
    const place = asking.at + words.length;
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(place, place);
    });
  };
  const addDocuments = (more: Cited[]) =>
    setDocuments((before) => [
      ...before,
      ...more.filter((one) => !before.some((other) => other.id === one.id)),
    ]);
  const offers: Offer[] = asking
    ? [
        ...people
          .filter((one) => one.name.toLowerCase().includes(query))
          .slice(0, 6)
          .map((one) => ({
            key: `person:${one.id}`,
            name: one.name,
            hint: t("Persona"),
            icon: User,
            pick: () => {
              setNamed((before) => [...before.filter((other) => other.id !== one.id), one]);
              put(`@${one.name} `);
            },
          })),
        ...(found && found.query === query ? found.packages : []).map((one) => ({
          key: `package:${one.id}`,
          name: `${one.ref} ${one.title}`,
          hint: t("Paquete"),
          icon: SquareCheck,
          pick: () => put(`${one.ref} `),
        })),
        ...(brings && found && found.query === query ? found.documents : []).map((one) => ({
          key: `document:${one.id}`,
          name: one.title,
          hint: t("Documento"),
          icon: FileText,
          pick: () => {
            addDocuments([one]);
            put("");
          },
        })),
      ]
    : [];
  const open = offers.length > 0;

  const look = (value: string, caret: number) => {
    const typed = /(?:^|\s)@([^\s@]{0,40})$/.exec(value.slice(0, caret));
    setAsking(typed ? { at: caret - typed[1]!.length - 1, query: typed[1]!.toLowerCase() } : null);
    setActive(0);
  };
  const attach = (more: readonly File[]) => setFiles((before) => [...before, ...more].slice(0, 20));
  const something = Boolean(text.trim()) || files.length + documents.length > 0;
  const clear = () => {
    setText("");
    setOutside(false);
    setNamed([]);
    setFiles([]);
    setDocuments([]);
    setSeeing(false);
  };
  const send = async () => {
    if (busy || !something) return;
    if (outside && files.length + documents.length)
      return toast(t("Los archivos y los documentos solo van en comentarios internos."), "danger");
    setBusy(true);
    const mentions = named.filter((one) => text.includes(`@${one.name}`)).map((one) => one.id);
    const done = await onSend({ body: text, mentions, open: outside, files, documents });
    setBusy(false);
    // Whoever has begun another one meanwhile keeps it.
    if (done && !initial && (area.current?.value ?? text) === text) clear();
  };
  const keys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      return void send();
    }
    const format =
      (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
        ? KEYS[event.key.toLowerCase()]
        : undefined;
    if (format) {
      event.preventDefault();
      return giveFormat(area.current, format);
    }
    if (!open) return;
    const at = Math.min(active, offers.length - 1);
    const moves: Record<string, () => void> = {
      ArrowDown: () => setActive((at + 1) % offers.length),
      ArrowUp: () => setActive((at - 1 + offers.length) % offers.length),
      Enter: () => offers[at]!.pick(),
      Tab: () => offers[at]!.pick(),
      Escape: () => setAsking(null),
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    move();
  };
  const tool =
    "grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-50";
  const dropped =
    "flex max-w-full items-center rounded-md border border-line bg-inset pl-3 text-sm";
  return (
    <div
      className={`grid gap-2 rounded-md ${over ? "outline-2 outline-accent" : ""}`}
      onDragOver={(event) => {
        if (!brings || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        if (!brings || !event.dataTransfer.files.length) return;
        event.preventDefault();
        setOver(false);
        attach([...event.dataTransfer.files]);
      }}
    >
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
      <div className="relative rounded-lg border border-line bg-inset focus-within:border-accent">
        <WriterBar
          area={area}
          busy={busy}
          seeing={seeing}
          brings={pkg ? brings : null}
          onSee={() => setSeeing(!seeing)}
          onAttach={() => picker.current?.click()}
          onCite={() => setPicking(true)}
        />
        {seeing ? (
          <div className="max-h-60 min-h-20 overflow-y-auto px-3 py-2">
            {text.trim() ? (
              <div className={SAID}>
                <Prose source={text} title={action} />
              </div>
            ) : (
              <p className="text-sm text-muted">{t("Nada todavía.")}</p>
            )}
          </div>
        ) : null}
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
          onPaste={(event) => {
            const pasted = [...event.clipboardData.files];
            if (!brings || !pasted.length) return;
            event.preventDefault();
            attach(pasted);
          }}
          onBlur={() => setAsking(null)}
          hidden={seeing}
          className={`field-sizing-content max-h-60 min-h-20 w-full resize-none bg-transparent px-3 py-2 text-sm outline-none ${seeing ? "hidden" : "block"}`}
        />
        <ul
          id={list}
          role="listbox"
          aria-label={t("Personas, paquetes y documentos")}
          hidden={!open}
          className={`absolute inset-x-0 z-10 max-h-72 space-y-[3px] overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-2xl ${foot ? "bottom-full mb-1" : "top-full mt-1"}`}
        >
          {offers.map((one, index) => (
            <li
              key={one.key}
              id={`${list}-${index}`}
              role="option"
              aria-selected={index === active}
              // Before the field loses its focus, which would close the list.
              onMouseDown={(event) => event.preventDefault()}
              onClick={one.pick}
              className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md px-3 text-sm ${index === active ? "bg-elevated" : ""}`}
            >
              <one.icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate">{one.name}</span>
              <span className="shrink-0 text-xs text-muted">{one.hint}</span>
            </li>
          ))}
        </ul>
      </div>
      {files.length + documents.length ? (
        <ul data-ui="comment-attached" className="flex flex-wrap gap-2">
          {files.map((file, index) => (
            <li key={`${file.name} ${index}`} className={dropped}>
              <Paperclip aria-hidden="true" className="size-4 shrink-0 text-muted" />
              <span className="ml-2 min-w-0 truncate">{file.name}</span>
              <button
                type="button"
                disabled={busy}
                aria-label={t("Quitar {0}", { 0: file.name })}
                onClick={() => setFiles((before) => before.filter((one) => one !== file))}
                className={tool}
              >
                <X className="size-4" />
              </button>
            </li>
          ))}
          {documents.map((one) => (
            <li key={one.id} className={dropped}>
              <FileText aria-hidden="true" className="size-4 shrink-0 text-muted" />
              <span className="ml-2 min-w-0 truncate">{one.title}</span>
              <button
                type="button"
                disabled={busy}
                aria-label={t("Quitar {0}", { 0: one.title })}
                onClick={() => setDocuments((before) => before.filter((other) => other !== one))}
                className={tool}
              >
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {pkg ? (
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              attach([...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
        ) : null}
        <span id={help} className="mr-auto text-xs text-muted">
          {pkg
            ? t("Con @ nombras a personas, paquetes y documentos. Ctrl+Intro para enviar.")
            : t("Ctrl+Intro para enviar. Con @ mencionas a alguien.")}
        </span>
        {onCancel ? (
          <button type="button" onClick={onCancel} className={PLAIN}>
            {t("Cancelar")}
          </button>
        ) : null}
        {foot && something ? (
          <button type="button" disabled={busy} onClick={clear} className={PLAIN}>
            {t("Descartar")}
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy || !something}
          onClick={() => void send()}
          className={PRIMARY}
        >
          {busy ? t("Enviando…") : action}
        </button>
      </div>
      {picking ? (
        <VaultPicker
          ui="comment-vault-picker"
          title={t("Citar un documento")}
          folders
          load={(query) => packageDocuments({ data: { query } })}
          chosen={[]}
          onClose={() => setPicking(false)}
          onPick={(items) => {
            setPicking(false);
            addDocuments(
              items.map((item) => ({
                kind: item.kind === "portfolio" ? "portfolio" : "document",
                id: item.docId,
                shareId: item.shareId,
                title: item.title,
              })),
            );
          }}
        />
      ) : null}
    </div>
  );
}
