/** The columns of each page across: what says what a row is goes in all of them. */
export function blocksOf(widths: readonly number[], labels: number, room: number): number[][] {
  const fixed = widths.slice(0, labels).reduce((sum, one) => sum + one, 0);
  const lead = Array.from({ length: labels }, (_, at) => at);
  const blocks: number[][] = [];
  let now: number[] = [];
  let used = fixed;
  for (let at = labels; at < widths.length; at += 1) {
    if (now.length && used + widths[at]! > room) {
      blocks.push([...lead, ...now]);
      now = [];
      used = fixed;
    }
    now.push(at);
    used += widths[at]!;
  }
  blocks.push([...lead, ...now]);
  return blocks;
}
