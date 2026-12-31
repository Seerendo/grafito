import { Search, X } from "lucide-react";
import { t } from "@/app/i18n";

/** Compact search field with icon; does not autofocus when mounted. */
export function SearchField({
  value,
  onChange,
  placeholder,
  className = "h-11 flex-1",
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** Its height and how it takes the room. */
  className?: string;
}) {
  return (
    <label
      data-field
      className={`flex min-w-0 items-center gap-1.5 rounded-md border border-line bg-inset px-3 text-sm ${className}`}
    >
      <Search className="size-4 shrink-0 text-faint" aria-hidden="true" />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        autoComplete="off"
        className="min-w-0 flex-1 bg-transparent pl-2 text-fg caret-accent outline-none placeholder:indent-1 placeholder:text-faint [&::-webkit-search-cancel-button]:hidden"
      />
      {value ? (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label={t("Limpiar búsqueda")}
          className="grid size-6 shrink-0 place-items-center rounded text-faint hover:text-fg"
        >
          <X className="size-3.5" />
        </button>
      ) : null}
    </label>
  );
}
