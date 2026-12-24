const MINUTE = 60_000;

/** At most `most` a minute for each name. In the memory of this process. */
export function limiter(most: number): (name: string) => boolean {
  const seen = new Map<string, { since: number; count: number }>();
  return (name) => {
    const now = Date.now();
    const entry = seen.get(name);
    if (!entry || now - entry.since > MINUTE) {
      if (seen.size > 5000) seen.clear();
      seen.set(name, { since: now, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= most;
  };
}
