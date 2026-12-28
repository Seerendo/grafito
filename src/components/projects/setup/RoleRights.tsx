import { useState } from "react";
import { t } from "@/app/i18n";
import { PRIMARY } from "@/app/projects/look";
import { QUIET } from "@/app/projects/setup";
import { iconOf } from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import type { RoleRights as Right } from "@/server/projects/catalog";

type Type = { id: string; name: string; icon: string; archived: boolean };
type Line = Omit<Right, "roleId">;

const all = (typeId: string): Line => ({
  typeId,
  sees: 1,
  edits: 2,
  creates: true,
  comments: true,
  deletes: true,
});
const FLAGS = [
  { id: "creates", label: "Crear" },
  { id: "comments", label: "Comentar" },
  { id: "deletes", label: "Eliminar los suyos" },
] as const;

/** What a role may do with each type of package. */
export function RoleRights({
  role,
  types,
  rights,
  busy,
  onClose,
  onSave,
}: {
  role: { id: string; name: string; level: number };
  types: Type[];
  rights: Right[];
  busy: boolean;
  onClose: () => void;
  onSave: (lines: Line[]) => Promise<void>;
}) {
  const [lines, setLines] = useState(() => {
    const written = new Map(
      rights
        .filter((one) => one.roleId === role.id)
        .map(({ roleId: _, ...line }) => [line.typeId, line] as const),
    );
    // One put away keeps what was said of it, although it is not shown.
    return types.map((type) => written.get(type.id) ?? all(type.id));
  });
  const set = (typeId: string, change: Partial<Line>) =>
    setLines((now) => now.map((one) => (one.typeId === typeId ? { ...one, ...change } : one)));
  const works = role.level > 1;
  return (
    <Modal title={t("Permisos de {0} por tipo", { 0: role.name })} onClose={onClose} keepOpen wide>
      <form
        data-ui="role-rights"
        className="@container grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void onSave(lines);
        }}
      >
        <p className="text-sm text-muted">
          {t(
            "«Los suyos» son los que creó, los que tiene asignados y aquellos en los que participa. Quien tiene varios papeles puede lo que le permita cualquiera de ellos, y quien dirige el proyecto lo puede todo.",
          )}
        </p>
        <ul className="divide-y divide-line">
          {types.map((type, index) => {
            const line = lines[index]!;
            const Icon = iconOf(type.icon);
            if (type.archived) return null;
            return (
              <li
                key={type.id}
                data-type={type.id}
                role="group"
                aria-label={type.name}
                className="grid items-center gap-x-4 gap-y-2 py-3 text-sm @3xl:grid-cols-[minmax(8rem,1fr)_11rem_11rem_auto]"
              >
                <span className="flex min-w-0 items-center gap-2 font-medium">
                  <Icon className="size-4 shrink-0 text-muted" />
                  <span className="truncate">{type.name}</span>
                </span>
                <label className="grid gap-1">
                  <span className="text-xs text-muted">{t("Ver")}</span>
                  <Select
                    value={String(line.sees)}
                    onChange={(value) => set(type.id, { sees: Number(value) })}
                  >
                    <option value="1">{t("Todos")}</option>
                    <option value="0">{t("Solo los suyos")}</option>
                  </Select>
                </label>
                {works ? (
                  <>
                    <label className="grid gap-1">
                      <span className="text-xs text-muted">{t("Cambiar")}</span>
                      <Select
                        value={String(line.edits)}
                        onChange={(value) => set(type.id, { edits: Number(value) })}
                      >
                        <option value="2">{t("Todos")}</option>
                        <option value="1">{t("Solo los suyos")}</option>
                        <option value="0">{t("Ninguno")}</option>
                      </Select>
                    </label>
                    <span className="flex flex-wrap gap-x-4">
                      {FLAGS.map((flag) => (
                        <label
                          key={flag.id}
                          className="flex min-h-11 cursor-pointer items-center gap-2"
                        >
                          <input
                            type="checkbox"
                            checked={line[flag.id]}
                            onChange={(event) => set(type.id, { [flag.id]: event.target.checked })}
                          />
                          {t(flag.label)}
                        </label>
                      ))}
                    </span>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => setLines(types.map((type) => all(type.id)))}
            className={`${QUIET} mr-auto`}
          >
            {t("Permitir todo")}
          </button>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy} className={PRIMARY}>
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
