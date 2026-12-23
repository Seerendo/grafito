/**
 * The name of a copy among those already there: the same one when it is free, else «Acta
 * copia.pdf», «Acta copia 2.pdf»… The name given is taken from then on.
 */
export function copyName(name: string, taken: Set<string>): string {
  const dot = /^(.+?)(\.[^.\s]{1,10})$/s.exec(name);
  const stem = (dot?.[1] ?? name).replace(/ copia(?: \d+)?$/, "");
  const extension = dot?.[2] ?? "";
  let free = name;
  for (let index = 1; taken.has(free.toLowerCase()); index += 1)
    free = `${stem} copia${index > 1 ? ` ${index}` : ""}${extension}`;
  taken.add(free.toLowerCase());
  return free;
}

/** The text of a copied note: its first heading follows the title when it was the same. */
export function copiedText(content: string, before: string, after: string): string {
  const [first = ""] = content.split("\n", 1);
  return first.trimEnd() === `# ${before}` ? `# ${after}${content.slice(first.length)}` : content;
}
