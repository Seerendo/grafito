import { Building2, EllipsisVertical, Plus, UserRound, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PALETTE } from "@/app/calendar/entry";
import { zone } from "@/app/calendar/dates";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { InviteOutside } from "@/components/share/InviteOutside";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { useContextMenu } from "@/components/ui/use-context-menu";
import {
  calendarCreate,
  calendarDelete,
  calendarExport,
  calendarFindPeople,
  calendarImport,
  calendarInvite,
  calendarLeave,
  calendarOutside,
  calendarPeople,
  calendarPreference,
  calendarRename,
  calendarShare,
  calendarUninvite,
  type ShownCalendar,
} from "@/server/calendar.functions";
import type { CalendarShare, CalendarSubject } from "@/server/calendar";

/**
 * The calendars the person has, in groups, each with its color and a box to show it; and what
 * can be done with one: its name, its color, who it is shared with, and .ics files.
 */

const GROUPS: { kinds: ShownCalendar["kind"][]; label: string }[] = [
  { kinds: ["own"], label: "Mis calendarios" },
  { kinds: ["org"], label: "Organizaciones" },
  { kinds: ["shared"], label: "Compartidos conmigo" },
  { kinds: ["mail", "scheduled"], label: "Correo" },
];

const field = "h-10 w-full min-w-0 rounded-md border border-line bg-inset px-3 text-sm";
const button = "h-10 rounded-md border border-line px-3 text-sm hover:bg-elevated";
const primary =
  "h-10 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50";

type Dialog =
  { kind: "new" } | { kind: "edit" | "share" | "delete"; calendar: ShownCalendar } | null;

export function CalendarList({
  calendars,
  colorOf,
  onChange,
  onReload,
}: {
  calendars: ShownCalendar[];
  colorOf: (id: string) => string;
  /** Change it on screen at once. */
  onChange: (calendars: ShownCalendar[]) => void;
  onReload: () => void;
}) {
  const menu = useContextMenu();
  const [dialog, setDialog] = useState<Dialog>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const into = useRef("");

  const show = async (ids: ReadonlySet<string>) => {
    const changed = calendars.filter((item) => item.shown !== ids.has(item.id));
    onChange(calendars.map((item) => ({ ...item, shown: ids.has(item.id) })));
    await Promise.all(
      changed.map((item) =>
        calendarPreference({ data: { id: item.id, shown: ids.has(item.id) } }).catch(() => null),
      ),
    );
    onReload();
  };
  const toggle = (calendar: ShownCalendar) => {
    const ids = new Set(calendars.filter((item) => item.shown).map((item) => item.id));
    if (!ids.delete(calendar.id)) ids.add(calendar.id);
    void show(ids);
  };

  const download = async (calendar: ShownCalendar) => {
    const answer = await calendarExport({ data: { id: calendar.id } }).catch(() => null);
    if (!answer?.ok) return toast(t(answer?.error ?? "No se pudo completar."), "danger");
    const url = URL.createObjectURL(new Blob([answer.ics], { type: "text/calendar" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = answer.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const bring = async (file: File) => {
    if (file.size > 5_000_000) return toast(t("El archivo supera los 5 MB."), "danger");
    const answer = await calendarImport({
      data: { id: into.current, ics: await file.text(), timeZone: zone() },
    }).catch(() => null);
    if (!answer?.ok) return toast(t(answer?.error ?? "No se pudo completar."), "danger");
    toast(
      answer.skipped
        ? t("{0} eventos importados; {1} no se pudieron leer", {
            0: answer.added,
            1: answer.skipped,
          })
        : t("{0} eventos importados", { 0: answer.added }),
    );
    onReload();
  };
  const leave = async (calendar: ShownCalendar) => {
    const answer = await calendarLeave({ data: { id: calendar.id } }).catch(() => null);
    if (!answer?.ok) toast(t(answer?.error ?? "No se pudo completar."), "danger");
    onReload();
  };

  const items = (calendar: ShownCalendar) => [
    { label: t("Ver solo este"), onClick: () => void show(new Set([calendar.id])) },
    {
      label: t("Nombre y color"),
      onClick: () => setDialog({ kind: "edit", calendar }),
    },
    ...(calendar.kind !== "mail" && calendar.kind !== "scheduled"
      ? [
          ...(calendar.level === "manage"
            ? [
                {
                  label: calendar.kind === "org" ? t("Quién puede agendar") : t("Compartir"),
                  onClick: () => setDialog({ kind: "share", calendar }),
                },
              ]
            : []),
          { label: t("Exportar (.ics)"), onClick: () => void download(calendar) },
          ...(calendar.level !== "read"
            ? [
                {
                  label: t("Importar (.ics)"),
                  onClick: () => {
                    into.current = calendar.id;
                    chooser.current?.click();
                  },
                },
              ]
            : []),
          ...(calendar.kind === "shared"
            ? [{ label: t("Dejar de verlo"), onClick: () => void leave(calendar) }]
            : []),
          ...(calendar.kind === "own"
            ? [
                {
                  label: t("Borrar"),
                  danger: true,
                  onClick: () => setDialog({ kind: "delete", calendar }),
                },
              ]
            : []),
        ]
      : []),
  ];

  return (
    <div data-ui="calendar-list" className="flex flex-col gap-3">
      {GROUPS.map((group) => {
        const own = calendars.filter((item) => group.kinds.includes(item.kind));
        if (!own.length) return null;
        return (
          <section key={group.label}>
            <div className="flex h-8 items-center pl-1.5">
              <h3 className="flex-1 text-xs font-medium text-faint">{t(group.label)}</h3>
              {group.kinds[0] === "own" ? (
                <button
                  type="button"
                  aria-label={t("Nuevo calendario")}
                  title={t("Nuevo calendario")}
                  onClick={() => setDialog({ kind: "new" })}
                  className="grid size-7 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
                >
                  <Plus className="size-4" />
                </button>
              ) : null}
            </div>
            <ul>
              {own.map((calendar) => (
                <li
                  key={calendar.id}
                  data-calendar={calendar.name}
                  data-level={calendar.level}
                  onContextMenu={(event) => menu.open(event, items(calendar))}
                  className="group flex items-center rounded-md hover:bg-elevated"
                >
                  <label className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-1 pl-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={calendar.shown}
                      onChange={() => toggle(calendar)}
                      className="size-4 shrink-0"
                      style={{ accentColor: colorOf(calendar.id) }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">
                        {calendar.kind === "scheduled" ? t(calendar.name) : calendar.name}
                        {calendar.kind === "mail" && calendar.level === "read"
                          ? ` · ${t("Solo lectura")}`
                          : null}
                      </span>
                      {calendar.ownerName ? (
                        <span className="block truncate text-xs text-faint">
                          {calendar.ownerName}
                        </span>
                      ) : null}
                    </span>
                  </label>
                  <button
                    type="button"
                    aria-label={t("Opciones de {0}", { 0: calendar.name })}
                    onClick={(event) => menu.open(event, items(calendar))}
                    className="grid size-8 shrink-0 place-items-center rounded-md text-faint group-hover:text-muted hover:text-fg"
                  >
                    <EllipsisVertical className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <input
        ref={chooser}
        type="file"
        hidden
        accept=".ics,text/calendar"
        aria-label={t("Importar (.ics)")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void bring(file);
        }}
      />
      {menu.element}
      {dialog?.kind === "new" || dialog?.kind === "edit" ? (
        <NameDialog
          calendar={dialog.kind === "edit" ? dialog.calendar : null}
          color={
            dialog.kind === "edit"
              ? colorOf(dialog.calendar.id)
              : PALETTE[calendars.length % PALETTE.length]!
          }
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            onReload();
          }}
        />
      ) : null}
      {dialog?.kind === "share" ? (
        <ShareCalendar calendar={dialog.calendar} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === "delete" ? (
        <DeleteCalendar
          calendar={dialog.calendar}
          onClose={() => setDialog(null)}
          onDeleted={() => {
            setDialog(null);
            onReload();
          }}
        />
      ) : null}
    </div>
  );
}

export function NameDialog({
  calendar,
  color: first,
  onClose,
  onSaved,
}: {
  calendar: ShownCalendar | null;
  color: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(calendar?.name ?? "");
  const [color, setColor] = useState(first);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The name of a calendar of others is theirs; the color is each person's.
  const named =
    !calendar ||
    (calendar.level === "manage" && (calendar.kind === "own" || calendar.kind === "org"));
  const save = async () => {
    setBusy(true);
    const answers = calendar
      ? await Promise.all([
          named && name !== calendar.name
            ? calendarRename({ data: { id: calendar.id, name } }).catch(() => null)
            : { ok: true as const },
          color !== first
            ? calendarPreference({ data: { id: calendar.id, color } }).catch(() => null)
            : { ok: true as const },
        ])
      : [await calendarCreate({ data: { name, color } }).catch(() => null)];
    setBusy(false);
    const failed = answers.find((answer) => !answer?.ok);
    if (failed === undefined) onSaved();
    else setError(failed && !failed.ok ? failed.error : "No se pudo guardar.");
  };
  return (
    <Modal title={calendar ? t("Calendario") : t("Nuevo calendario")} onClose={onClose}>
      <form
        data-ui="calendar-name"
        className="flex flex-col gap-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <input
          autoFocus={named}
          required
          disabled={!named}
          maxLength={120}
          aria-label={t("Nombre")}
          placeholder={t("Nombre")}
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={`${field} disabled:opacity-60`}
        />
        <div role="radiogroup" aria-label={t("Color")} className="flex flex-wrap gap-2">
          {[...new Set([first.toLowerCase(), ...PALETTE])].map((item) => (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={color.toLowerCase() === item}
              aria-label={item}
              onClick={() => setColor(item)}
              className={`size-8 rounded-full ${color.toLowerCase() === item ? "outline-2 outline-offset-2 outline-fg" : ""}`}
              style={{ background: item }}
            />
          ))}
        </div>
        {error ? (
          <p role="alert" className="text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={button}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy} className={primary}>
            {t("Guardar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteCalendar({
  calendar,
  onClose,
  onDeleted,
}: {
  calendar: ShownCalendar;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal title={t("¿Borrar «{0}»?", { 0: calendar.name })} onClose={onClose}>
      <div className="flex flex-col gap-3 text-sm">
        <p>{t("Se borran también todos sus eventos, para ti y para quienes lo comparten.")}</p>
        {error ? (
          <p role="alert" className="text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" autoFocus onClick={onClose} className={button}>
            {t("Cancelar")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void calendarDelete({ data: { id: calendar.id } })
                .catch(() => null)
                .then((answer) => {
                  setBusy(false);
                  if (answer?.ok) onDeleted();
                  else setError(answer?.error ?? "No se pudo borrar.");
                });
            }}
            className="h-10 rounded-md bg-danger px-4 font-medium text-bg disabled:opacity-50"
          >
            {t("Borrar")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Who else sees a calendar, or schedules in it. */
function ShareCalendar({ calendar, onClose }: { calendar: ShownCalendar; onClose: () => void }) {
  const [people, setPeople] = useState<CalendarShare[] | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<CalendarSubject[]>([]);
  const [error, setError] = useState("");
  const org = calendar.kind === "org";
  const { id } = calendar;

  const read = useCallback(async () => {
    const answer = await calendarPeople({ data: { id } }).catch(() => null);
    if (answer?.ok) setPeople(answer.people);
    else setError(answer?.error ?? "No se pudo completar.");
  }, [id]);
  const readOutside = useCallback(() => calendarOutside({ data: { id } }), [id]);
  const [outsideAccess, setOutsideAccess] = useState<"read" | "edit">(org ? "edit" : "read");
  useEffect(() => {
    void read();
  }, [read]);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      if (query.trim().length < 2) return setFound([]);
      void calendarFindPeople({ data: { query } })
        .catch(() => null)
        .then((answer) => {
          if (!alive) return;
          setFound(answer?.ok ? answer.found : []);
          setError(
            answer?.ok ? "" : "No se pudo buscar. Comprueba la conexión y vuelve a intentarlo.",
          );
        });
    }, 200);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query]);

  const set = async (subject: CalendarSubject, access: "read" | "edit" | null) => {
    setError("");
    const answer = await calendarShare({
      data: { id, kind: subject.kind, subject: subject.id, access },
    }).catch(() => null);
    if (!answer?.ok) return setError(answer?.error ?? "No se pudo guardar.");
    setPeople((current) => {
      const rest = (current ?? []).filter(
        (item) => item.kind !== subject.kind || item.id !== subject.id,
      );
      if (access === null) return rest;
      const before = (current ?? []).some(
        (item) => item.kind === subject.kind && item.id === subject.id,
      );
      return before
        ? (current ?? []).map((item) =>
            item.kind === subject.kind && item.id === subject.id ? { ...item, access } : item,
          )
        : [...rest, { ...subject, access, outside: false }];
    });
    // Whether they are of another instance is known by the server.
    if (access) void read();
  };
  const add = (subject: CalendarSubject) => {
    setQuery("");
    setFound([]);
    void set(subject, org ? "edit" : "read");
  };
  const icon = (kind: CalendarSubject["kind"]) =>
    kind === "org" ? (
      <Building2 aria-hidden="true" className="size-4 shrink-0 text-faint" />
    ) : (
      <UserRound aria-hidden="true" className="size-4 shrink-0 text-faint" />
    );
  const free = found.filter(
    (item) => !people?.some((other) => other.kind === item.kind && other.id === item.id),
  );

  return (
    <Modal
      title={
        org
          ? t("Quién agenda en «{0}»", { 0: calendar.name })
          : t("Compartir «{0}»", { 0: calendar.name })
      }
      onClose={onClose}
    >
      <div data-ui="calendar-share" className="flex min-h-72 flex-col gap-3 text-sm">
        <div className="relative">
          <input
            autoFocus
            role="combobox"
            aria-expanded={free.length > 0}
            aria-controls="calendar-share-found"
            aria-label={t("Persona u organización")}
            placeholder={t("Persona u organización")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && free[0]) add(free[0]);
            }}
            className={field}
          />
          {free.length ? (
            <ul
              id="calendar-share-found"
              role="listbox"
              className="absolute inset-x-0 top-11 z-10 max-h-60 overflow-y-auto rounded-md border border-line bg-surface p-1 shadow-xl"
            >
              {free.map((item) => (
                <li key={`${item.kind}:${item.id}`} role="option" aria-selected={false}>
                  <button
                    type="button"
                    onClick={() => add(item)}
                    className="flex min-h-10 w-full items-center gap-2.5 rounded px-2 text-left hover:bg-elevated"
                  >
                    {icon(item.kind)}
                    <span className="min-w-0 flex-1 truncate">{item.name}</span>
                    <span className="truncate text-xs text-faint">{item.detail}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        {org ? (
          <p className="flex min-h-11 items-center gap-2.5 border-b border-line/60">
            {icon("org")}
            <span className="min-w-0 flex-1 truncate">{t("Toda la organización")}</span>
            <span className="pr-3 text-muted">{t("Puede ver")}</span>
          </p>
        ) : null}
        <ul className="flex flex-col">
          {(people ?? []).map((item) => (
            <li
              key={`${item.kind}:${item.id}`}
              data-share={item.name}
              className="flex min-h-12 items-center gap-2.5 border-b border-line/60"
            >
              {icon(item.kind)}
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.name}</span>
                {item.detail && item.detail !== item.name ? (
                  <span className="block truncate text-xs text-faint">{item.detail}</span>
                ) : null}
              </span>
              <Select
                label={t("Permiso de {0}", { 0: item.name })}
                height="h-9"
                value={item.access}
                onChange={(access) => void set(item, access as "read" | "edit")}
              >
                <option value="read">{t("Puede ver")}</option>
                <option value="edit">{t("Puede agendar")}</option>
              </Select>
              <button
                type="button"
                aria-label={t("Quitar {0}", { 0: item.name })}
                onClick={() => void set(item, null)}
                className="grid size-9 place-items-center rounded-md text-faint hover:bg-elevated hover:text-fg"
              >
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
        {people?.some((item) => item.outside) ? (
          <p data-ui="calendar-goes-out" className="text-xs text-muted">
            {t(
              "Las personas de otras instancias ven este calendario entero, también lo que se escriba después.",
            )}
          </p>
        ) : null}
        <InviteOutside
          title={t("Compartir con alguien de otra instancia")}
          note={t(
            "Verá el calendario entero, también lo que se escriba después. Le llega un aviso a su instancia y lo ve cuando entre. Si ese usuario no existe, nadie te lo dirá.",
          )}
          noRole="Las personas de {0} no pueden usar el calendario aquí. Lo decide quien administra."
          read={readOutside}
          send={(to) => calendarInvite({ data: { id, ...to, access: outsideAccess } })}
          takeBack={(invitation) => calendarUninvite({ data: { id, invitation } })}
        >
          <Select
            label={t("Permiso")}
            height="h-11"
            value={outsideAccess}
            onChange={(access) => setOutsideAccess(access as "read" | "edit")}
          >
            <option value="read">{t("Puede ver")}</option>
            <option value="edit">{t("Puede agendar")}</option>
          </Select>
        </InviteOutside>
        {error ? (
          <p role="alert" className="text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="mt-auto flex justify-end">
          <button type="button" onClick={onClose} className={primary}>
            {t("Listo")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
