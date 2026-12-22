import { Shield, UserMinus, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useChatLive } from "@/app/chat/live";
import { t } from "@/app/i18n";
import { usePeople, type Person } from "@/app/people";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { MAX_NAME, type Conversation } from "@/domain/chat";
import {
  chatChangeGroup,
  chatCreateGroup,
  chatMembers,
  chatOpenDirect,
  chatPeople,
  type GroupChange,
} from "@/server/chat.functions";
import type { Member } from "@/server/chat";

const NOBODY: ReadonlySet<string> = new Set();

async function loadPeople(query: string): Promise<Person[]> {
  const answer = await chatPeople({ data: { query } });
  return answer.ok ? answer.people : [];
}

const PRIMARY =
  "h-10 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50";

/** People found by name; `without` are left out. */
function PeopleList({
  without = NOBODY,
  onPick,
}: {
  without?: ReadonlySet<string>;
  onPick: (person: Person) => void;
}) {
  const [query, setQuery] = useState("");
  const people = usePeople(loadPeople, query, NOBODY);
  const shown = people?.filter((person) => !without.has(person.id));
  return (
    <>
      <div className="flex">
        <SearchField value={query} onChange={setQuery} placeholder={t("Buscar personas")} />
      </div>
      <ul data-ui="chat-people" className="mt-2 max-h-72 overflow-y-auto">
        {!shown ? (
          <li className="p-2 text-sm text-faint">{t("Cargando…")}</li>
        ) : shown.length === 0 ? (
          <li className="p-2 text-sm text-faint">
            {t("Nadie con ese nombre puede usar el chat.")}
          </li>
        ) : (
          shown.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                onClick={() => onPick(person)}
                className="flex w-full items-baseline gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-elevated"
              >
                <span className="truncate text-fg">{person.name}</span>
                <span className="truncate text-xs text-faint">{person.loginName}</span>
              </button>
            </li>
          ))
        )}
      </ul>
    </>
  );
}

/** Those already chosen; a click takes one away. */
function Chosen({ people, onDrop }: { people: Person[]; onDrop: (id: string) => void }) {
  if (!people.length) return null;
  return (
    <ul className="mb-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
      {people.map((person) => (
        <li key={person.id}>
          <button
            type="button"
            title={t("Quitar")}
            onClick={() => onDrop(person.id)}
            className="flex items-center gap-1 rounded-full bg-elevated py-1 pr-2 pl-3 text-xs text-fg"
          >
            {person.name}
            <X className="size-3 text-faint" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function useChosen() {
  const [people, setPeople] = useState<Person[]>([]);
  const ids = useMemo(() => new Set(people.map((person) => person.id)), [people]);
  return {
    people,
    ids,
    add: (person: Person) =>
      setPeople((all) => (all.some((item) => item.id === person.id) ? all : [...all, person])),
    drop: (id: string) => setPeople((all) => all.filter((item) => item.id !== id)),
  };
}

/** Write to somebody, or make a group. */
export function NewChat({
  start,
  onClose,
  onOpen,
}: {
  start: "direct" | "group";
  onClose: () => void;
  onOpen: (conversation: Conversation) => void;
}) {
  const [group, setGroup] = useState(start === "group");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const chosen = useChosen();

  const finish = async (work: ReturnType<typeof chatOpenDirect | typeof chatCreateGroup>) => {
    setBusy(true);
    setError("");
    const answer = await work.catch(() => null);
    setBusy(false);
    if (answer?.ok) onOpen(answer.conversation);
    else setError(answer?.error ?? "No se pudo completar.");
  };

  return (
    <Modal title={group ? t("Nuevo grupo") : t("Nueva conversación")} onClose={onClose}>
      {group ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void finish(chatCreateGroup({ data: { name, people: [...chosen.ids] } }));
          }}
        >
          <label className="mb-3 block text-sm">
            <span className="text-muted">{t("Nombre del grupo")}</span>
            <input
              value={name}
              maxLength={MAX_NAME}
              autoFocus
              onChange={(event) => setName(event.target.value)}
              className="mt-1 h-11 w-full rounded-md border border-line bg-inset px-3 text-fg outline-none"
            />
          </label>
          <Chosen people={chosen.people} onDrop={chosen.drop} />
          <PeopleList without={chosen.ids} onPick={chosen.add} />
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setGroup(false)}
              className="h-10 rounded-md px-4 text-sm text-muted hover:text-fg"
            >
              {t("Atrás")}
            </button>
            <button
              type="submit"
              disabled={busy || !name.trim() || !chosen.people.length}
              className={PRIMARY}
            >
              {t("Crear grupo")}
            </button>
          </div>
        </form>
      ) : (
        <>
          <PeopleList
            onPick={(person) => {
              if (!busy) void finish(chatOpenDirect({ data: { userId: person.id } }));
            }}
          />
          <button
            type="button"
            onClick={() => setGroup(true)}
            className="mt-3 h-10 w-full rounded-md border border-line text-sm text-fg hover:bg-elevated"
          >
            {t("Nuevo grupo")}
          </button>
        </>
      )}
      {error ? <p className="mt-3 text-sm text-danger">{t(error)}</p> : null}
    </Modal>
  );
}

export function RenameGroup({
  conversation,
  onClose,
}: {
  conversation: Conversation;
  onClose: () => void;
}) {
  const [name, setName] = useState(conversation.name);
  const [error, setError] = useState("");
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const answer = await chatChangeGroup({
      data: { conversationId: conversation.id, change: { do: "rename", name } },
    }).catch(() => null);
    if (answer?.ok) onClose();
    else setError(answer?.error ?? "No se pudo completar.");
  };
  return (
    <Modal title={t("Cambiar el nombre")} onClose={onClose}>
      <form onSubmit={(event) => void save(event)}>
        <input
          value={name}
          maxLength={MAX_NAME}
          autoFocus
          aria-label={t("Nombre del grupo")}
          onChange={(event) => setName(event.target.value)}
          className="h-11 w-full rounded-md border border-line bg-inset px-3 text-sm text-fg outline-none"
        />
        {error ? <p className="mt-2 text-sm text-danger">{t(error)}</p> : null}
        <div className="mt-4 flex justify-end">
          <button type="submit" disabled={!name.trim()} className={PRIMARY}>
            {t("Guardar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Who is in a group or a channel; whoever runs a group adds and removes. */
export function Members({
  conversation,
  onClose,
}: {
  conversation: Conversation;
  onClose: () => void;
}) {
  const { id, admin } = conversation;
  const me = useChatLive((state) => state.me);
  const [found, setFound] = useState<{ members: Member[]; total: number } | null>(null);
  const [adding, setAdding] = useState(false);
  const chosen = useChosen();
  const load = useCallback(async () => {
    const answer = await chatMembers({ data: { conversationId: id } }).catch(() => null);
    if (answer?.ok) setFound(answer);
    else toast(answer?.error ?? "No se pudo completar.", "danger");
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  const inside = useMemo(
    () => new Set([...(found?.members.map((member) => member.id) ?? []), ...chosen.ids]),
    [found, chosen.ids],
  );
  const act = async (what: GroupChange) => {
    const answer = await chatChangeGroup({ data: { conversationId: id, change: what } }).catch(
      () => null,
    );
    if (!answer?.ok) toast(answer?.error ?? "No se pudo completar.", "danger");
    await load();
    return Boolean(answer?.ok);
  };

  if (adding)
    return (
      <Modal title={t("Añadir personas")} onClose={onClose}>
        <p className="mb-3 text-sm text-muted">
          {t("Quien entra ve también lo que se escribió antes.")}
        </p>
        <Chosen people={chosen.people} onDrop={chosen.drop} />
        <PeopleList without={inside} onPick={chosen.add} />
        <div className="mt-3 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setAdding(false)}
            className="h-10 rounded-md px-4 text-sm text-muted hover:text-fg"
          >
            {t("Atrás")}
          </button>
          <button
            type="button"
            disabled={!chosen.people.length}
            onClick={() =>
              void act({ do: "add", people: [...chosen.ids] }).then((ok) => {
                if (!ok) return;
                for (const person of chosen.people) chosen.drop(person.id);
                setAdding(false);
              })
            }
            className={PRIMARY}
          >
            {t("Añadir")}
          </button>
        </div>
      </Modal>
    );
  return (
    <Modal title={t("Personas")} onClose={onClose}>
      {conversation.kind === "space" ? (
        <p className="mb-3 text-sm text-muted">
          {t("En este canal están siempre los miembros de la organización del espacio.")}
        </p>
      ) : null}
      {!found ? (
        <p className="text-sm text-faint">{t("Cargando…")}</p>
      ) : (
        <ul data-ui="chat-members" className="max-h-80 overflow-y-auto">
          {found.members.map((member) => (
            <li key={member.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm">
              <span
                aria-hidden
                title={member.online ? t("Con Grafito abierto") : undefined}
                className={`size-2 shrink-0 rounded-full ${member.online ? "bg-accent" : "bg-line"}`}
              />
              <span className="min-w-0 flex-1 truncate text-fg">
                {member.name}
                {member.id === me ? ` (${t("tú")})` : ""}
                {member.online ? (
                  <span className="sr-only"> {t("Con Grafito abierto")}</span>
                ) : null}
                {member.admin ? (
                  <span className="ml-2 text-xs text-faint">{t("Administra")}</span>
                ) : null}
              </span>
              {admin && member.id !== me ? (
                <>
                  <button
                    type="button"
                    title={
                      member.admin ? t("Quitar la administración") : t("Dar la administración")
                    }
                    aria-label={
                      member.admin
                        ? t("Quitar la administración a {0}", { 0: member.name })
                        : t("Dar la administración a {0}", { 0: member.name })
                    }
                    onClick={() =>
                      void act({ do: "admin", userId: member.id, admin: !member.admin })
                    }
                    className={`grid size-8 shrink-0 place-items-center rounded-md hover:bg-elevated ${member.admin ? "text-accent" : "text-faint hover:text-fg"}`}
                  >
                    <Shield className="size-4" />
                  </button>
                  <button
                    type="button"
                    title={t("Quitar del grupo")}
                    aria-label={t("Quitar a {0} del grupo", { 0: member.name })}
                    onClick={() => void act({ do: "remove", userId: member.id })}
                    className="grid size-8 shrink-0 place-items-center rounded-md text-faint hover:bg-elevated hover:text-danger"
                  >
                    <UserMinus className="size-4" />
                  </button>
                </>
              ) : null}
            </li>
          ))}
          {found.total > found.members.length ? (
            <li className="px-2 py-1.5 text-sm text-faint">
              {t("y {0} más", { 0: found.total - found.members.length })}
            </li>
          ) : null}
        </ul>
      )}
      {admin ? (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="mt-3 h-10 w-full rounded-md border border-line text-sm text-fg hover:bg-elevated"
        >
          {t("Añadir personas")}
        </button>
      ) : null}
    </Modal>
  );
}
