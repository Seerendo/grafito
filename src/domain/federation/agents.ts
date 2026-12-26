/**
 * Reading at another instance with an assistant (docs/FEDERATION-MCP-DESIGN.md): it asks that
 * instance, with a key that the person made there during a visit.
 */

export const AGENT_PATH = "/api/federation/mcp";
export const AGENT_KEY_PREFIX = "gfa_";

/** How long a key may be asked for, in days. None is without end. */
export const AGENT_KEY_DAYS = [1, 7, 30] as const;
export const AGENT_KEYS = 5;
/** Without coming in for longer than this, the keys stop until the next visit. */
export const AGENT_VISIT_DAYS = 7;

export const AGENT_BYTES = 64 * 1024;
/** Of one person, a minute, with all their keys. */
export const AGENT_A_MINUTE = 60;
/** Bad keys from one address, a minute. */
export const AGENT_BAD_A_MINUTE = 30;
/** For all the people of one instance. The others wait a little. */
export const AGENT_AT_ONCE = 4;
export const AGENT_WAIT_MS = 5_000;

/** By name, and not "those that do not write": one added tomorrow is out. */
export const AGENT_TOOLS = [
  "list_portfolios",
  "list_notes",
  "search_notes",
  "read_note",
  "query_table",
] as const;
