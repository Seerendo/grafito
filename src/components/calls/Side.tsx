import {
  Check,
  EllipsisVertical,
  Hand,
  Link2,
  Mic,
  MicOff,
  SendHorizontal,
  UserPlus,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { copyLink } from "@/app/calls/live";
import { act, did, seeChat, useSession, write } from "@/app/calls/session";
import { useChatLive } from "@/app/chat/live";
import { intl, t } from "@/app/i18n";
import { useChosen, type Person } from "@/app/people";
import { Avatar } from "@/components/chat/Avatar";
import { Formatted } from "@/components/chat/Formatted";
import { Modal } from "@/components/ui/Modal";
import { Chosen, PeopleList } from "@/components/ui/PeopleList";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { MAX_CALL_TEXT, runsCall, type Call, type CallPerson } from "@/domain/calls";
import { callInvite, callPeople } from "@/server/calls.functions";
import { PRIMARY } from "./look";

const ICON =
  "grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg";

/** One of the panels beside the call; on a narrow window it covers it. */
export function Panel({
  ui,
  title,
  onClose,
  children,
}: {
  ui: string;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <aside
      data-ui={ui}
      aria-label={title}
      className="absolute inset-0 z-10 flex min-h-0 flex-col border-line bg-surface @3xl:static @3xl:w-88 @3xl:shrink-0 @3xl:border-l"
    >
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-line pr-2 pl-4">
        <h2 className="text-sm font-semibold">{title}</h2>
        <button type="button" aria-label={t("Cerrar")} onClick={onClose} className={ICON}>
          <X className="size-4" />
        </button>
      </header>
      {children}
    </aside>
  );
}

// ── The people ───────────────────────────────────────────────────────────────

/** With more people than this, there is a box to look for one. */
const MANY = 8;

export function People({
  call,
  onPin,
  onInvite,
}: {
  call: Call;
  onPin: (id: string) => void;
  onInvite: () => void;
}) {
  const seats = useSession((state) => state.seats);
  const me = useChatLive((state) => state.me);
  const [sought, setSought] = useState("");
  const menu = useContextMenu();
  const runs = runsCall(call.me);
  const heard = useMemo(() => new Map(seats.map((seat) => [seat.id, seat])), [seats]);
  const asking = call.people.filter((person) => person.state === "asking");
  const inside = call.people.filter((person) => heard.has(person.id));
  const wanted = sought.trim().toLocaleLowerCase();
  const found = inside.filter((person) => person.name.toLocaleLowerCase().includes(wanted));
  const loud = runs ? inside.filter((person) => person.id !== me && heard.get(person.id)?.mic) : [];
  const silence = async () => {
    for (const person of loud) if (!(await act(person.id, "mute"))) return;
  };
  const coming = call.people.filter(
    (person) => person.state === "invited" && !heard.has(person.id),
  );
  const options = (person: CallPerson) => [
    { label: t("Fijar"), onClick: () => onPin(person.id) },
    ...(person.hand && (runs || person.id === me)
      ? [{ label: t("Bajar la mano"), onClick: () => void act(person.id, "hand-down") }]
      : []),
    ...(runs && person.id !== me
      ? [
          ...(heard.get(person.id)?.mic
            ? [{ label: t("Silenciar"), onClick: () => void act(person.id, "mute") }]
            : []),
          ...(person.role === "member"
            ? [{ label: t("Que también dirija"), onClick: () => void act(person.id, "cohost") }]
            : person.role === "cohost"
              ? [{ label: t("Que ya no dirija"), onClick: () => void act(person.id, "member") }]
              : []),
          ...(person.role === "host"
            ? []
            : [
                {
                  label: t("Sacar de la videollamada"),
                  danger: true,
                  onClick: () => void act(person.id, "remove"),
                },
              ]),
        ]
      : []),
  ];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <div className="flex gap-2">
        <button type="button" onClick={onInvite} className={`${PRIMARY} min-w-0 flex-1`}>
          <UserPlus className="size-4" />
          {t("Llamar a más personas")}
        </button>
        <button
          type="button"
          aria-label={t("Copiar el enlace")}
          title={t("Copiar el enlace")}
          onClick={() => copyLink(call.id)}
          className="grid size-11 shrink-0 place-items-center rounded-md border border-line text-fg hover:bg-elevated"
        >
          <Link2 className="size-4" />
        </button>
      </div>
      {inside.length > MANY ? (
        <input
          type="search"
          value={sought}
          onChange={(event) => setSought(event.target.value)}
          aria-label={t("Buscar personas")}
          placeholder={t("Buscar personas")}
          className="mt-3 h-10 w-full rounded-md border border-line bg-inset px-3 text-sm text-fg"
        />
      ) : null}
      {runs && asking.length ? (
        <Group title={t("Quieren entrar")}>
          {asking.map((person) => (
            <Row key={person.id} person={person}>
              <button
                type="button"
                aria-label={t("No dejar entrar a {0}", { 0: person.name })}
                title={t("No dejar entrar")}
                onClick={() => void act(person.id, "refuse")}
                className={ICON}
              >
                <X className="size-4" />
              </button>
              <button
                type="button"
                aria-label={t("Dejar entrar a {0}", { 0: person.name })}
                title={t("Dejar entrar")}
                onClick={() => void act(person.id, "admit")}
                className={`${ICON} text-accent`}
              >
                <Check className="size-4" />
              </button>
            </Row>
          ))}
        </Group>
      ) : null}
      <Group
        title={t("En la videollamada ({0})", { 0: inside.length })}
        aside={
          loud.length > 1 ? (
            <button
              type="button"
              onClick={() => void silence()}
              className="rounded-md px-2 py-1 text-xs text-accent hover:bg-elevated"
            >
              {t("Silenciar a todos")}
            </button>
          ) : null
        }
      >
        {found.map((person) => (
          <Row
            key={person.id}
            person={person}
            note={
              person.role === "host"
                ? t("Anfitrión")
                : person.role === "cohost"
                  ? t("También dirige")
                  : ""
            }
            you={person.id === me}
          >
            {person.hand ? (
              <Hand aria-label={t("Mano levantada")} className="size-4 shrink-0 text-accent" />
            ) : null}
            {heard.get(person.id)?.mic ? (
              <Mic aria-label={t("Micrófono encendido")} className="size-4 shrink-0 text-muted" />
            ) : (
              <MicOff aria-label={t("Micrófono apagado")} className="size-4 shrink-0 text-faint" />
            )}
            <button
              type="button"
              aria-label={t("Opciones de {0}", { 0: person.name })}
              onClick={(event) => menu.open(event, options(person))}
              className={ICON}
            >
              <EllipsisVertical className="size-4" />
            </button>
          </Row>
        ))}
      </Group>
      {coming.length ? (
        <Group title={t("Llamados")}>
          {coming.map((person) => (
            <Row key={person.id} person={person} />
          ))}
        </Group>
      ) : null}
      {menu.element}
    </div>
  );
}

const Group = ({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) => (
  <section className="mt-4">
    <div className="mb-1 flex min-h-6 items-center justify-between gap-2">
      <h3 className="text-xs font-semibold text-muted">{title}</h3>
      {aside}
    </div>
    <ul>{children}</ul>
  </section>
);

function Row({
  person,
  note = "",
  you = false,
  children,
}: {
  person: CallPerson;
  note?: string;
  you?: boolean;
  children?: ReactNode;
}) {
  return (
    <li
      data-person={person.id}
      className="flex min-h-12 items-center gap-3 rounded-md px-1 text-sm hover:bg-elevated"
    >
      <Avatar id={person.id} name={person.name} className="size-8 rounded-full! text-[11px]" />
      <span className="min-w-0 flex-1">
        <span className="block truncate">
          {you ? t("{0} (tú)", { 0: person.name }) : person.name}
        </span>
        {note ? <span className="block text-xs text-faint">{note}</span> : null}
      </span>
      {children}
    </li>
  );
}

async function loadPeople(query: string): Promise<Person[]> {
  const answer = await callPeople({ data: { query } });
  if (!answer.ok) throw new Error(answer.error);
  return answer.people;
}

export function Invite({ call, onClose }: { call: Call; onClose: () => void }) {
  const seats = useSession((state) => state.seats);
  const chosen = useChosen();
  const [busy, setBusy] = useState(false);
  const without = useMemo(
    () => new Set([...seats.map((seat) => seat.id), ...chosen.ids]),
    [seats, chosen.ids],
  );
  return (
    <Modal title={t("Llamar a más personas")} onClose={onClose}>
      <Chosen people={chosen.people} onDrop={chosen.drop} />
      <PeopleList
        load={loadPeople}
        nobody={t("Nadie con ese nombre puede usar las videollamadas.")}
        without={without}
        onPick={chosen.add}
      />
      <div className="mt-3 flex justify-end">
        <button
          type="button"
          disabled={busy || !chosen.people.length}
          onClick={() => {
            setBusy(true);
            void did(callInvite({ data: { callId: call.id, people: [...chosen.ids] } })).then(
              (ok) => (ok ? onClose() : setBusy(false)),
            );
          }}
          className={PRIMARY}
        >
          {t("Llamar")}
        </button>
      </div>
    </Modal>
  );
}

// ── The chat of the call ─────────────────────────────────────────────────────

export function CallChat({ call }: { call: Call }) {
  const me = useChatLive((state) => state.me);
  const [text, setText] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const low = useRef(true);
  useEffect(() => {
    seeChat(true);
    return () => seeChat(false);
  }, []);
  useEffect(() => {
    if (low.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [call.messages.length]);
  const send = () => {
    const said = text.trim();
    if (!said) return;
    low.current = true;
    setText("");
    void write(said).then((ok) => {
      if (!ok) setText((now) => now || said);
    });
  };
  return (
    <>
      <div
        ref={list}
        role="log"
        aria-label={t("Mensajes")}
        tabIndex={0}
        onScroll={({ currentTarget: box }) => {
          low.current = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
        }}
        className="min-h-0 flex-1 overflow-y-auto p-3 text-sm"
      >
        <p className="mb-3 rounded-md bg-inset p-2 text-xs text-muted">
          {t(
            "Lo ven todas las personas de la videollamada, también quien entre después, y se borra al terminar. A diferencia del chat de Grafito, no está cifrado de extremo a extremo.",
          )}
        </p>
        {call.messages.map((message, index) => {
          const mine = message.authorId === me;
          const before = call.messages[index - 1];
          const goesOn = before?.authorId === message.authorId && message.at - before.at < 120_000;
          return (
            <div
              key={message.id}
              data-ui="call-message"
              className={`flex flex-col ${mine ? "items-end pl-8" : "items-start pr-8"} ${goesOn ? "mt-1" : "mt-4"}`}
            >
              {goesOn ? null : (
                <p className="mb-1 flex max-w-full items-baseline gap-2 text-xs">
                  <span className="truncate font-semibold">{mine ? t("Tú") : message.author}</span>
                  <time className="shrink-0 text-faint">
                    {new Date(message.at).toLocaleTimeString(intl(), { timeStyle: "short" })}
                  </time>
                </p>
              )}
              <div
                className={`max-w-full rounded-xl px-3 py-2 break-words whitespace-pre-wrap ${mine ? "bg-accent/20" : "bg-elevated"}`}
              >
                <Formatted text={message.text} me={me} />
              </div>
            </div>
          );
        })}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
        className="flex shrink-0 items-end gap-2 border-t border-line p-2"
      >
        <textarea
          value={text}
          rows={Math.min(5, text.split("\n").length)}
          maxLength={MAX_CALL_TEXT}
          aria-label={t("Escribe un mensaje")}
          placeholder={t("Escribe un mensaje")}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send();
          }}
          className="min-h-11 min-w-0 flex-1 resize-none rounded-md border border-line bg-inset px-3 py-2.5 text-sm text-fg outline-none"
        />
        <button
          type="submit"
          aria-label={t("Enviar")}
          disabled={!text.trim()}
          className="grid size-11 shrink-0 place-items-center rounded-md bg-accent text-accent-fg disabled:opacity-50"
        >
          <SendHorizontal className="size-4" />
        </button>
      </form>
    </>
  );
}
