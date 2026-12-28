import { Plus } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { PLAIN } from "@/app/projects/look";
import { failed, fieldOf, localDay, useSecretCheck } from "@/app/projects/work";
import { Select } from "@/components/ui/Select";
import type { WorkOptions } from "@/server/projects/query";
import { packageCreate } from "@/server/packages.functions";

/** The type each project was last given one of: the next one is often the same. */
const last = new Map<string, string>();

/** A package with only its title, where it will be: written, Enter, and the next one. */
export function QuickAdd({
  projectId,
  types,
  parent,
  onMade,
  onClose,
}: {
  projectId: string;
  types: WorkOptions["types"];
  /** Made inside this one. */
  parent: { id: string; ref: string } | null;
  onMade: () => void;
  /** Only where it can be taken away. */
  onClose?: () => void;
}) {
  const [title, setTitle] = useState("");
  const [typeId, setTypeId] = useState(
    () =>
      last.get(projectId) ??
      (types.find((one) => one.id === "task") ?? types.find((one) => !one.issue) ?? types[0])?.id ??
      "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const secret = useSecretCheck();
  const make = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !title.trim()) return;
    if (!(await secret.check([title], "save"))) return;
    setBusy(true);
    const answer = await packageCreate({
      data: { projectId, typeId, title, parentId: parent?.id ?? null, today: localDay() },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) {
      const { error, fields } = failed(answer);
      const asks = fields.some((one) => fieldOf(one.field) !== "title");
      return setError(
        asks
          ? "Ese tipo pide más datos: créalo con «Nuevo paquete»."
          : (fields[0]?.message ?? error),
      );
    }
    last.set(projectId, typeId);
    setError("");
    setTitle("");
    onMade();
    input.current?.focus();
  };
  if (!types.length) return null;
  return (
    <form
      data-ui="quick-add"
      onSubmit={(event) => void make(event)}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !onClose) return;
        event.stopPropagation();
        onClose();
      }}
      className="flex flex-wrap items-center gap-2 p-2"
    >
      <Plus aria-hidden="true" className="ml-1 size-4 shrink-0 text-muted" />
      <Select
        label={t("Tipo")}
        value={typeId}
        onChange={setTypeId}
        className="w-36 shrink-0 text-sm"
      >
        {types.map((one) => (
          <option key={one.id} value={one.id}>
            {t(one.name)}
          </option>
        ))}
      </Select>
      <input
        ref={input}
        autoFocus={onClose !== undefined}
        value={title}
        maxLength={300}
        aria-label={
          parent
            ? t("Título de la subtarea de {0}", { 0: parent.ref })
            : t("Título del nuevo paquete")
        }
        placeholder={
          parent
            ? t("Subtarea de {0}: escribe y pulsa Intro", { 0: parent.ref })
            : t("Añadir: escribe un título y pulsa Intro")
        }
        onChange={(event) => setTitle(event.target.value)}
        className="h-11 min-w-40 flex-1 rounded-md border border-transparent bg-transparent px-3 text-sm hover:border-line focus:border-line focus:bg-inset"
      />
      {title.trim() ? (
        <button type="submit" disabled={busy} className={PLAIN}>
          {t("Añadir")}
        </button>
      ) : null}
      {onClose ? (
        <button type="button" onClick={onClose} className={PLAIN}>
          {t("Cerrar")}
        </button>
      ) : null}
      {error ? (
        <p role="alert" className="w-full px-2 text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      {secret.element}
    </form>
  );
}
