import {
  AtSign,
  Bold,
  Code,
  Eye,
  FileText,
  Italic,
  Link,
  List,
  ListOrdered,
  ListTodo,
  Paperclip,
  Quote,
  SquareCode,
  Strikethrough,
} from "lucide-react";
import type { RefObject } from "react";
import { t } from "@/app/i18n";
import { giveFormat, typeIn } from "@/app/projects/give-format";
import type { Format } from "@/domain/projects/format";

const FORMATS: { format: Format; label: string; icon: typeof Bold }[] = [
  { format: "bold", label: "Negrita", icon: Bold },
  { format: "italic", label: "Itálica", icon: Italic },
  { format: "strike", label: "Tachado", icon: Strikethrough },
  { format: "code", label: "Código", icon: Code },
  { format: "block", label: "Bloque de código", icon: SquareCode },
  { format: "link", label: "Enlace", icon: Link },
  { format: "bullets", label: "Lista", icon: List },
  { format: "numbers", label: "Lista numerada", icon: ListOrdered },
  { format: "tasks", label: "Lista de tareas", icon: ListTodo },
  { format: "quote", label: "Cita", icon: Quote },
];
const TOOL =
  "grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-50 aria-pressed:bg-elevated aria-pressed:text-fg";

/** What helps to write a comment: its format, what goes with it and how it will look. */
export function WriterBar({
  area,
  busy,
  seeing,
  brings,
  onSee,
  onAttach,
  onCite,
}: {
  area: RefObject<HTMLTextAreaElement | null>;
  busy: boolean;
  /** What it will look like is seen, in place of what is written. */
  seeing: boolean;
  /** Files and documents may go with it; null where they never do. */
  brings: boolean | null;
  onSee: () => void;
  onAttach: () => void;
  onCite: () => void;
}) {
  const tool = (label: string, Icon: typeof Bold, off: boolean, onClick: () => void) => (
    <button
      key={label}
      type="button"
      disabled={busy || off}
      aria-label={t(label)}
      title={t(label)}
      // The text stays selected.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={TOOL}
    >
      <Icon className="size-4" />
    </button>
  );
  return (
    <div
      role="toolbar"
      data-ui="comment-format"
      aria-label={t("Formato")}
      className="flex flex-wrap items-center gap-0.5 border-b border-line p-1"
    >
      {FORMATS.map(({ format, label, icon }) =>
        tool(label, icon, seeing, () => giveFormat(area.current, format)),
      )}
      <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-line" />
      {tool("Nombrar a alguien o algo", AtSign, seeing, () => {
        const field = area.current;
        if (!field) return;
        const { selectionStart: from, selectionEnd: to, value } = field;
        typeIn(field, from, to, from && !/\s/.test(value[from - 1]!) ? " @" : "@");
      })}
      {brings === null
        ? null
        : [
            tool("Adjuntar archivos", Paperclip, !brings, onAttach),
            tool("Citar un documento", FileText, !brings, onCite),
          ]}
      <button
        type="button"
        aria-pressed={seeing}
        aria-label={t("Ver cómo queda")}
        title={t("Ver cómo queda")}
        onClick={onSee}
        className={`${TOOL} ml-auto`}
      >
        <Eye className="size-4" />
      </button>
    </div>
  );
}
