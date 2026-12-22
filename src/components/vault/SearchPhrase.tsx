import { markSpans, type Passage } from "@/domain/search-text";

/** Bold every occurrence of the search phrase in a title. */
export function Marked({ text, query }: { text: string; query: string }) {
  return markSpans(text, query).map((span, index) =>
    span.mark ? (
      <strong key={index} className="font-semibold text-fg">
        {span.text}
      </strong>
    ) : (
      <span key={index}>{span.text}</span>
    ),
  );
}

/** One document excerpt per match, with the phrase bolded. */
export function PassageLines({
  passages,
  more = 0,
  moreLabel = "",
  onPick,
}: {
  passages: Passage[];
  more?: number;
  moreLabel?: string;
  /** A click on one goes to that very place; the result itself opens at the first. */
  onPick?: (passage: Passage) => void;
}) {
  if (passages.length === 0) return null;
  return (
    <>
      {passages.map((passage, index) => (
        <span
          key={index}
          data-ui="search-passage"
          onClick={
            onPick
              ? (event) => {
                  event.stopPropagation();
                  onPick(passage);
                }
              : undefined
          }
          className={`block truncate rounded pl-6 text-xs text-muted ${onPick ? "hover:bg-accent/15 hover:text-fg" : ""}`}
        >
          {passage.before}
          <strong className="font-semibold text-fg">{passage.match}</strong>
          {passage.after}
        </span>
      ))}
      {more > 0 && moreLabel ? (
        <span className="block truncate pl-6 text-xs text-faint">{moreLabel}</span>
      ) : null}
    </>
  );
}
