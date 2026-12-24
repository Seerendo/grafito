/**
 * The trust between the Hub and a node is what somebody decided, and it is stored. Whether the
 * node is reachable follows from its last contact, and it is not: a suspended node may also be
 * offline, and neither says anything about the other.
 */

export const TRUST_STATES = [
  "pending",
  "enrolling",
  "active",
  "suspended",
  "revoked",
  "disconnected",
] as const;
export type TrustState = (typeof TRUST_STATES)[number];

export type Side = "hub" | "node";

/** Who may take a node from one state to another. What is not here cannot happen. */
const MOVES: Record<TrustState, Partial<Record<TrustState, readonly Side[]>>> = {
  pending: { enrolling: ["node"], revoked: ["hub"] },
  // Active only once the node confirmed what it delegates; the caller checks it.
  enrolling: { active: ["hub"], revoked: ["hub"], disconnected: ["node"] },
  active: { suspended: ["hub", "node"], revoked: ["hub"], disconnected: ["node"] },
  suspended: { active: ["hub", "node"], revoked: ["hub"], disconnected: ["node"] },
  // Final: coming back takes a new invitation.
  revoked: {},
  disconnected: {},
};

/** `suspendedBy`: only whoever suspended the trust may resume it. */
export function canMove(
  from: TrustState,
  to: TrustState,
  by: Side,
  suspendedBy?: Side | null,
): boolean {
  if (!MOVES[from][to]?.includes(by)) return false;
  return !(from === "suspended" && to === "active") || suspendedBy === by;
}

export type Connectivity = "unknown" | "online" | "degraded" | "offline";

/**
 * `lastSeen` is a time of this instance's clock. Degraded: it reports something failing, or it is
 * late by more than two heartbeats.
 */
export function connectivity(
  lastSeen: number | null,
  now: number,
  limits: { heartbeatSeconds: number; offlineSeconds: number },
  failing = false,
): Connectivity {
  if (lastSeen === null) return "unknown";
  const late = (now - lastSeen) / 1000;
  if (late > limits.offlineSeconds) return "offline";
  return failing || late > limits.heartbeatSeconds * 2 ? "degraded" : "online";
}
