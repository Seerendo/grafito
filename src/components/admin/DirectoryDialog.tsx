import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import { addFromDirectory, searchDirectory } from "@/server/directory.functions";

type Person = { uid: string; name: string; email: string | null; added: boolean };

/**
 * Search the directory (LDAP or Active Directory) and add the people picked, with a role, before
 * their first sign-in. Those who already have an account are shown, not offered.
 */
export function DirectoryDialog({
  roles,
  onClose,
  onAdded,
}: {
  roles: { id: string; name: string }[];
  onClose: () => void;
  onAdded: () => void;
}) {
  const [text, setText] = useState("");
  const [people, setPeople] = useState<Person[] | null>(null);
  const [more, setMore] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [roleId, setRoleId] = useState(
    roles.find((role) => role.id === "miembro")?.id ?? roles[0]?.id ?? "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{
    added: string[];
    skipped: { uid: string; reason: string }[];
  }>();

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (text.trim().length < 2) return;
    setBusy(true);
    setError("");
    setDone(undefined);
    const result = await searchDirectory({ data: { text } }).catch(() => null);
    setBusy(false);
    if (!result) return setError(t("No se pudo conectar con el directorio."));
    if (!result.ok) return setError(t(result.error));
    setPeople(result.people);
    setMore(result.more);
    setPicked(new Set());
  };

  const add = async () => {
    setBusy(true);
    setError("");
    const result = await addFromDirectory({ data: { uids: [...picked], roleId } }).catch(
      () => null,
    );
    setBusy(false);
    if (!result) return setError(t("No se pudo guardar."));
    if (!result.ok) return setError(t(result.error));
    setDone(result);
    setPeople((current) =>
      (current ?? []).map((person) =>
        picked.has(person.uid) && !result.skipped.some((item) => item.uid === person.uid)
          ? { ...person, added: true }
          : person,
      ),
    );
    setPicked(new Set());
    if (result.added.length > 0) onAdded();
  };

  return (
    <Modal title={t("Añadir desde el directorio")} onClose={onClose}>
      <div data-ui="directory-dialog" className="space-y-3">
        <form onSubmit={(event) => void search(event)} className="flex gap-2">
          <SearchField
            value={text}
            onChange={setText}
            placeholder={t("Nombre, usuario o correo")}
          />
          <button
            type="submit"
            disabled={busy || text.trim().length < 2}
            className="h-11 shrink-0 rounded-md border border-line px-4 text-sm text-fg hover:bg-elevated disabled:opacity-50"
          >
            {t("Buscar")}
          </button>
        </form>
        {people && people.length === 0 ? (
          <p className="text-sm text-muted">{t("Nadie en el directorio coincide.")}</p>
        ) : null}
        {people && people.length > 0 ? (
          <ul className="max-h-72 overflow-y-auto rounded-lg border border-line">
            {people.map((person) => (
              <li key={person.uid} className="border-b border-line last:border-b-0">
                <label
                  data-directory-person={person.uid}
                  className={`flex items-center gap-3 px-3 py-2 text-sm ${person.added ? "text-muted" : "cursor-pointer hover:bg-elevated"}`}
                >
                  <input
                    type="checkbox"
                    disabled={person.added}
                    checked={picked.has(person.uid)}
                    onChange={() =>
                      setPicked((current) => {
                        const next = new Set(current);
                        if (next.has(person.uid)) next.delete(person.uid);
                        else next.add(person.uid);
                        return next;
                      })
                    }
                    className="accent-accent"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{person.name}</span>
                    <span className="block truncate text-xs text-faint">
                      {person.uid}
                      {person.email ? ` · ${person.email}` : ""}
                    </span>
                  </span>
                  {person.added ? (
                    <span className="shrink-0 text-xs">{t("Ya tiene cuenta")}</span>
                  ) : null}
                </label>
              </li>
            ))}
          </ul>
        ) : null}
        {more ? (
          <p className="text-xs text-muted">{t("Hay más resultados: afina la búsqueda.")}</p>
        ) : null}
        {people && people.some((person) => !person.added) ? (
          <div className="flex flex-wrap items-end gap-2">
            <label className="block min-w-40 flex-1 text-sm">
              <span className="text-muted">{t("Rol")}</span>
              <Select value={roleId} onChange={setRoleId} className="mt-1">
                {roles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {t(role.name)}
                  </option>
                ))}
              </Select>
            </label>
            <button
              type="button"
              disabled={busy || picked.size === 0}
              onClick={() => void add()}
              className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
            >
              {picked.size > 1 ? t("Dar de alta a {0}", { 0: picked.size }) : t("Dar de alta")}
            </button>
          </div>
        ) : null}
        {done ? (
          <div data-ui="directory-result" className="space-y-1 text-sm">
            {done.added.length > 0 ? (
              <p className="text-accent">{t("Dados de alta: {0}", { 0: done.added.join(", ") })}</p>
            ) : null}
            {done.skipped.map((item) => (
              <p key={item.uid} className="text-danger">
                {item.uid}: {t(item.reason)}
              </p>
            ))}
          </div>
        ) : null}
        {error ? <p className="text-sm text-danger">{error}</p> : null}
      </div>
    </Modal>
  );
}
