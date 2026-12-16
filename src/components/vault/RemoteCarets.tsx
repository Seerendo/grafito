import { memo, useLayoutEffect, useRef, type RefObject } from "react";
import type { Person } from "@/app/presence";
import { personColor } from "@/domain/vault/live";

/**
 * Where the others are in a note being edited: their caret with their name, and what they have
 * selected. Drawn over the textarea, on copies of its text with the same typography and scroll.
 */
export const RemoteCarets = memo(function RemoteCarets({
  people,
  text,
  area,
  className,
}: {
  people: Person[];
  text: string;
  area: RefObject<HTMLTextAreaElement | null>;
  /** The textarea's own typography and margins. */
  className: string;
}) {
  const root = useRef<HTMLDivElement>(null);

  // The copies scroll with the textarea.
  useLayoutEffect(() => {
    const box = area.current;
    if (!box || people.length === 0) return;
    const follow = () => {
      for (const copy of root.current?.children ?? []) {
        copy.scrollTop = box.scrollTop;
        copy.scrollLeft = box.scrollLeft;
      }
    };
    follow();
    box.addEventListener("scroll", follow);
    return () => box.removeEventListener("scroll", follow);
  }, [area, people, text]);

  if (people.length === 0) return null;
  return (
    <div
      ref={root}
      aria-hidden
      data-ui="remote-carets"
      className="pointer-events-none absolute inset-0"
    >
      {people.map((person) => {
        const color = personColor(person.id);
        const start = Math.min(person.start, text.length);
        const end = Math.max(start, Math.min(person.end, text.length));
        return (
          <div
            key={person.id}
            className={`absolute inset-0 overflow-hidden text-transparent ${className}`}
          >
            {text.slice(0, start)}
            {end > start ? (
              <span style={{ backgroundColor: `${color}40` }}>{text.slice(start, end)}</span>
            ) : null}
            <span data-remote-caret={person.name} className="relative">
              <span
                className="absolute top-0 left-0 h-[1.2em] w-0.5"
                style={{ backgroundColor: color }}
              />
              <span
                className="absolute top-[1.25em] left-0 z-10 rounded-sm rounded-tl-none px-1 font-sans text-[0.65rem] leading-4 whitespace-nowrap text-white"
                style={{ backgroundColor: color }}
              >
                {person.name}
              </span>
            </span>
            {text.slice(end)}
            {"\n "}
          </div>
        );
      })}
    </div>
  );
});
