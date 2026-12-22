import hljs from "highlight.js/lib/common";

/** Those tried when the language is not said; trying them all takes long and guesses worse. */
const USUAL = [
  "typescript",
  "javascript",
  "python",
  "sql",
  "json",
  "xml",
  "bash",
  "java",
  "csharp",
  "cpp",
  "php",
  "go",
  "yaml",
];
/** With fewer points than this it could be anything. */
const SURE = 5;

/** The code as HTML with its colours, and what its language is called when it was said: a guess
 * is enough to colour it, not to give it a name. */
export function color(text: string, language: string): { html: string; name: string } | null {
  if (language) {
    const known = hljs.getLanguage(language);
    if (!known) return null;
    const { value } = hljs.highlight(text, { language, ignoreIllegals: true });
    return { html: value, name: known.name ?? language };
  }
  const { value, relevance, language: guessed } = hljs.highlightAuto(text, USUAL);
  if (!guessed || relevance < SURE) return null;
  return { html: value, name: "" };
}
