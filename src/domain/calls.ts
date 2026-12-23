/**
 * Video calls: there is only one kind, whether two people are in it or a hundred. What a browser
 * and the server both go by: who is in a call, how many fit, and how much picture each one gets.
 */

export const MAX_CALL_NAME = 120;
export const MAX_CALL_TEXT = 4000;
/** Invited at once. */
export const MAX_INVITED = 100;
/** A conversation rings for everybody up to this many people; in a larger one it is only said. */
export const MAX_RUNG = 20;
/** How long it rings. */
export const RING_MS = 45_000;
/** How long a place is kept for whoever has a pass and is not in yet. */
export const JOIN_MS = 60_000;

export type CallRole = "host" | "cohost" | "member";
export type CallState = "invited" | "asking" | "joining" | "in" | "out" | "declined" | "removed";

export type CallPerson = {
  id: string;
  name: string;
  role: CallRole;
  state: CallState;
  hand: boolean;
};

export type CallMessage = {
  id: string;
  authorId: string | null;
  author: string;
  text: string;
  at: number;
};

export type CallRecording = {
  id: string;
  state: "starting" | "going" | "stopping";
  /** Who asked for it. */
  by: string;
  startedAt: number;
};

/** A call as a list or a notice shows it. */
export type CallCard = { id: string; name: string; conversationId: string | null };

export type Call = CallCard & {
  createdAt: number;
  me: CallRole;
  people: CallPerson[];
  messages: CallMessage[];
  recording: CallRecording | null;
};

/** What the open browsers are told of calls, through the connection of the chat. */
export type CallEvent =
  /** Somebody is calling. */
  | { do: "ring"; call: CallCard; from: string }
  /** It no longer rings: answered in another window, or over. */
  | { do: "quiet"; callId: string }
  /** A conversation has a call going on, or no longer. */
  | { do: "open"; conversationId: string; call: CallCard | null }
  | { do: "ended"; callId: string }
  | { do: "person"; callId: string; person: CallPerson }
  | { do: "say"; callId: string; message: CallMessage }
  /** For who was at the door. */
  | { do: "answer"; callId: string; admitted: boolean }
  /** `stopped`: why, when it stopped by itself. */
  | { do: "recording"; callId: string; recording: CallRecording | null; stopped?: string };

export const runsCall = (role: CallRole) => role !== "member";

export type CallLimits = {
  /** Calls at the same time. */
  calls: number;
  /** People in one. */
  people: number;
  /** People in all of them. */
  total: number;
  /** Recordings at the same time. */
  recordings: number;
  /** What the calls may take of the server's upload, in Mbit/s. */
  mbps: number;
};

export const DEFAULT_LIMITS: CallLimits = {
  calls: 20,
  people: 100,
  total: 150,
  recordings: 2,
  mbps: 100,
};

/** The most an administrator may set; recordings, as many as the recorder takes. */
export const TOP_LIMITS: CallLimits = {
  calls: 200,
  people: 100,
  total: 2000,
  recordings: 4,
  mbps: 10_000,
};

/**
 * What each person receives in a call of a size. More people, less picture for each one: what the
 * server sends grows with the people times what each one sees, and this keeps it in bounds.
 */
export type Plan = {
  /** Cameras seen at once in the grid. */
  tiles: number;
  /** The quality of each one of the grid. */
  grid: "low" | "medium" | "high";
  /** The quality of whoever is alone or in the large picture. */
  focus: "low" | "medium" | "high";
  /** What it comes to for each person at most, in kbit/s. */
  kbps: number;
};

const PLANS: readonly (Plan & { upTo: number })[] = [
  { upTo: 2, tiles: 2, grid: "high", focus: "high", kbps: 1800 },
  { upTo: 4, tiles: 4, grid: "medium", focus: "high", kbps: 2300 },
  { upTo: 12, tiles: 9, grid: "low", focus: "medium", kbps: 1900 },
  { upTo: 50, tiles: 6, grid: "low", focus: "medium", kbps: 1500 },
  { upTo: Infinity, tiles: 4, grid: "low", focus: "medium", kbps: 950 },
];

export const planFor = (people: number): Plan => PLANS.find((plan) => people <= plan.upTo)!;

/** What a call of a size may take of the upload, in Mbit/s. Alone, nothing is sent. */
export const mbpsOf = (people: number): number =>
  people < 2 ? 0 : (people * planFor(people).kbps) / 1000;

/**
 * Why one more person does not fit in a call, or null. `others` is how many are in each of the
 * other calls.
 */
export function refusal(limits: CallLimits, inside: number, others: readonly number[]) {
  if (inside + 1 > limits.people) return "La llamada está completa: no caben más personas.";
  const total = others.reduce((sum, people) => sum + people, inside + 1);
  const sent = others.reduce((sum, people) => sum + mbpsOf(people), mbpsOf(inside + 1));
  // A larger call may take less than a smaller one: what counts is whether it goes past the limit.
  if (total > limits.total || (sent > limits.mbps && mbpsOf(inside + 1) > mbpsOf(inside)))
    return "Ahora mismo hay demasiadas personas en videollamadas. Inténtalo dentro de un rato.";
  return null;
}

/** A person's place in a list: who runs it first, then by name. */
export function byPlace(a: CallPerson, b: CallPerson): number {
  const rank = { host: 0, cohost: 1, member: 2 };
  return rank[a.role] - rank[b.role] || a.name.localeCompare(b.name);
}

/** The people of a call after one of them changed. */
export const withPerson = (people: readonly CallPerson[], person: CallPerson): CallPerson[] =>
  [...people.filter((item) => item.id !== person.id), person].sort(byPlace);

/** 5:07, or 1:02:07. */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const two = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours
    ? `${hours}:${two(minutes)}:${two(seconds % 60)}`
    : `${minutes}:${two(seconds % 60)}`;
}

/** What a shared screen may take, in kbit/s: it is seen by everybody at once. */
export const screenKbps = (people: number) => (people > 50 ? 700 : people > 12 ? 1000 : 1500);

/**
 * The order of the seats. Everybody keeps theirs, so faces do not jump around; whoever speaks from
 * another page comes to the first one, in the place of who has been quiet the longest. The first
 * seat is one's own.
 */
export function arrange(
  order: readonly string[],
  present: readonly string[],
  speaking: readonly string[],
  spokeAt: Readonly<Record<string, number>>,
  size: number,
): string[] {
  const here = new Set(present);
  const next = [...order.filter((id) => here.has(id))];
  const placed = new Set(next);
  next.push(...present.filter((id) => !placed.has(id)));
  for (const id of speaking) {
    const at = next.indexOf(id);
    if (at < size) continue;
    let quiet = -1;
    for (let index = 1; index < size; index += 1) {
      const other = next[index]!;
      if (speaking.includes(other)) continue;
      if (quiet < 0 || (spokeAt[other] ?? 0) < (spokeAt[next[quiet]!] ?? 0)) quiet = index;
    }
    if (quiet > 0) [next[quiet], next[at]] = [id, next[quiet]!];
  }
  return next;
}

/**
 * How `count` pictures fill a box the most: in how many columns and of what size. A picture may be a
 * little narrower or wider than the camera's: what is left over is cut at its edges.
 */
export function gridFor(count: number, width: number, height: number, gap = 8) {
  const [least, most] = count === 1 ? [0.6, 2.6] : [width > height ? 4 / 3 : 1, 2];
  let best = { columns: 1, width: 0, height: 0 };
  for (let columns = 1; columns <= count; columns += 1) {
    const rows = Math.ceil(count / columns);
    let wide = Math.max(0, (width - gap * (columns - 1)) / columns);
    let high = Math.max(0, (height - gap * (rows - 1)) / rows);
    if (wide > high * most) wide = high * most;
    else if (wide < high * least) high = wide / least;
    if (wide * high > best.width * best.height + 1)
      best = { columns, width: Math.floor(wide), height: Math.floor(high) };
  }
  return best;
}

/** The call a link leads to: the address of one of ours, or only its id. */
export function callInLink(text: string): string | null {
  return (
    /(?:^|[?&]call=)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:$|[&#])/i
      .exec(text.trim())?.[1]
      ?.toLowerCase() ?? null
  );
}
