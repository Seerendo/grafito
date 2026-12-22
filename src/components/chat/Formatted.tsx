import { Check, Copy } from "lucide-react";
import { Fragment, memo, useEffect, useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { EVERYBODY, type ChatMention } from "@/domain/chat";
import { parseMessage, type Node } from "@/domain/chat-format";

/** The text of a message with its format (domain/chat-format.ts). */
export const Formatted = memo(function Formatted({
  text,
  mentions,
  me,
}: {
  text: string;
  mentions?: ChatMention[];
  me: string;
}) {
  return drawn(parseMessage(text, mentions), me);
});

const MARKS = {
  bold: "strong",
  italic: "em",
  underline: "u",
  strike: "s",
} as const;

const drawn = (nodes: readonly Node[], me: string): ReactNode =>
  nodes.map((node, index) => <Fragment key={index}>{piece(node, me)}</Fragment>);

function piece(node: Node, me: string): ReactNode {
  switch (node.type) {
    case "text":
      return node.text;
    case "code":
      return (
        <code className="rounded border border-line bg-inset px-1 py-0.5 font-mono text-[0.85em]">
          {node.text}
        </code>
      );
    case "block":
      return <CodeBlock text={node.text} language={node.language} />;
    case "quote":
      return (
        <blockquote className="my-0.5 border-l-4 border-line pl-2.5 text-muted">
          {drawn(node.inside, me)}
        </blockquote>
      );
    case "link":
      return (
        <a
          href={node.href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent hover:underline"
        >
          {node.text}
        </a>
      );
    case "mention":
      return (
        <span
          data-ui="chat-mention"
          className={`rounded px-1 font-medium ${node.id === me || node.id === EVERYBODY ? "bg-accent text-accent-fg" : "bg-accent/15 text-accent"}`}
        >
          {node.text}
        </span>
      );
    default: {
      const Mark = MARKS[node.type];
      return <Mark>{drawn(node.inside, me)}</Mark>;
    }
  }
}

function CodeBlock({ text, language }: { text: string; language: string }) {
  const [colored, setColored] = useState<{ html: string; name: string } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let gone = false;
    // Its own file: only whoever sees code downloads it. Without it the code is there, plain.
    void import("./code-colors")
      .then(({ color }) => gone || setColored(color(text, language)))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [text, language]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const label = copied ? t("Copiado") : t("Copiar código");
  return (
    <figure
      data-ui="chat-code"
      className="my-1 max-w-3xl overflow-hidden rounded-lg border border-line bg-inset"
    >
      <figcaption className="flex h-8 items-center justify-between border-b border-line pr-1 pl-3 text-xs text-faint">
        <span>{colored?.name || language || t("Código")}</span>
        <button
          type="button"
          aria-label={label}
          title={label}
          onClick={() =>
            void navigator.clipboard?.writeText(text).then(
              () => setCopied(true),
              () => undefined,
            )
          }
          className="grid size-7 place-items-center rounded text-muted hover:bg-elevated hover:text-fg"
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </button>
      </figcaption>
      {/* Reached with the keyboard to be moved sideways. */}
      <pre
        tabIndex={0}
        aria-label={t("Código")}
        className="max-h-96 overflow-auto px-3 py-2 font-mono text-[13px] leading-normal break-normal whitespace-pre [overflow-wrap:normal]"
      >
        {colored ? (
          // Written by highlight.js, which escapes what it is given.
          <code dangerouslySetInnerHTML={{ __html: colored.html }} />
        ) : (
          <code>{text}</code>
        )}
      </pre>
    </figure>
  );
}
