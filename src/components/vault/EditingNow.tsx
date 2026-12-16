import { intl, t } from "@/app/i18n";
import type { Person } from "@/app/presence";
import { personColor } from "@/domain/vault/live";

/** Show other people editing the note; see app/presence.ts. */
export function EditingNow({ people }: { people: Person[] }) {
  if (people.length === 0) return null;
  const names = people.map((person) => person.name);
  const who = new Intl.ListFormat(intl(), { type: "conjunction" }).format(names);
  return (
    <p
      data-ui="editing-now"
      className="flex items-center gap-2 border-b border-line px-4 py-1.5 text-xs text-muted"
    >
      <span className="flex shrink-0 gap-1">
        {people.map((person) => (
          <span
            key={person.id}
            className="size-2 animate-pulse rounded-full"
            style={{ backgroundColor: personColor(person.id) }}
          />
        ))}
      </span>
      <span className="min-w-0 truncate">
        {names.length === 1
          ? t("{0} está editando esta nota.", { 0: who })
          : t("{0} están editando esta nota.", { 0: who })}
      </span>
    </p>
  );
}
