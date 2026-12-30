import {
  parseCalendarPlace,
  parseCallsPlace,
  parseChatPlace,
  parseMailPlace,
  parseProjectsPlace,
  type WindowView,
} from "@/domain/vault/windows";
import { isModuleWindow } from "@/domain/modules/windows";

/**
 * Addresses that open something on the desktop: /mail, /mail/calendar, /calendar, /chat, /calls,
 * /projects, /account and /admin redirect to the desktop with what to open in the search, so a link, a bookmark or the return
 * from an email provider shows its window. DesktopWindows.tsx opens it and clears the address.
 */
export type Launch = { open?: string; [key: string]: string | undefined };

const KEYS = [
  "box",
  "folder",
  "account",
  "view",
  "date",
  "section",
  "conversation",
  "call",
  "plan",
  "project",
  "work",
  "place",
  "tab",
  "oauth_code",
  "oauth_state",
  "oauth_error",
] as const;

/** Only the known keys, as short plain text. */
export function parseLaunch(search: Record<string, unknown>): Launch {
  const launch: Launch = {};
  if (typeof search.open === "string") launch.open = search.open;
  for (const key of KEYS) {
    const value = search[key];
    // The router reads a search value that looks like a number or a flag as one.
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
      launch[key] = String(value).slice(0, 4000);
  }
  return launch;
}

/** What the address asks to open, if anything. */
export function launchView(launch: Launch): WindowView | null {
  switch (launch.open) {
    case "mail":
      return { kind: "mail", ...parseMailPlace(launch) };
    case "agenda":
      return { kind: "mail", ...parseMailPlace({ ...launch, agenda: true }) };
    case "calendar":
      return { kind: "calendar", ...parseCalendarPlace(launch) };
    case "chat":
      return { kind: "chat", ...parseChatPlace(launch) };
    case "calls":
      return { kind: "calls", ...parseCallsPlace(launch) };
    case "projects":
      return { kind: "projects", ...parseProjectsPlace(launch) };
    case "account":
      return { kind: "account", section: launch.section ?? null };
    case "admin":
      return { kind: "admin" };
    default:
      return isModuleWindow(launch.open)
        ? { kind: "module", id: launch.open, ...(launch.place ? { place: launch.place } : {}) }
        : null;
  }
}

type OAuthReturn = { code: string | null; state: string | null; error: string | null };
let returned: OAuthReturn | null = null;

/** Keep the email provider's answer for the accounts screen, out of the address. */
export function keepOAuthReturn(launch: Launch): void {
  const { oauth_code: code, oauth_state: state, oauth_error: error } = launch;
  if (code || error) returned = { code: code ?? null, state: state ?? null, error: error ?? null };
}

/** The provider's answer, once. */
export function takeOAuthReturn(): OAuthReturn | null {
  const answer = returned;
  returned = null;
  return answer;
}
