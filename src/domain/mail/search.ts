/**
 * What is typed in the mail search box as a tsquery: every word must be there, and the last one
 * may be unfinished. The index keeps an address or a file name (ana.ruiz@empresa.com,
 * informe.pdf) as one word, not its pieces, so those are looked for whole as well as in pieces.
 */
export function tsQuery(text: string): string {
  const words = text
    .toLowerCase()
    .normalize("NFC")
    .split(/[^\p{L}\p{N}@._-]+/u)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean)
    .slice(0, 8);
  return words
    .map((word, index) => {
      const end = index === words.length - 1 ? ":*" : "";
      const pieces = word.split(/[^\p{L}\p{N}]+/u);
      const apart = pieces
        .map((piece, at) => `'${piece}'${at === pieces.length - 1 ? end : ""}`)
        .join(" & ");
      return pieces.length > 1 ? `('${word}'${end} | ${apart})` : apart;
    })
    .join(" & ");
}
