/** The name of the copy a PDF is signed on: "Contrato (firmas)", numbered when it is taken. */
export function signingName(name: string, taken: readonly string[]): string {
  const dot = /\.pdf$/i.exec(name);
  const stem = dot ? name.slice(0, dot.index) : name;
  const extension = dot ? dot[0] : "";
  const used = new Set(taken.map((item) => item.toLowerCase()));
  for (let index = 1; ; index += 1) {
    const candidate = `${stem} (firmas${index > 1 ? ` ${index}` : ""})${extension}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}
