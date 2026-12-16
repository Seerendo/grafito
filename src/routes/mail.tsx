import { createFileRoute, redirect } from "@tanstack/react-router";
import { parseLaunch } from "@/app/desktop-launch";

/** The mail, as a window of the desktop: /mail?box=sent, /mail?folder=…, /mail/calendar?view=week. */
export const Route = createFileRoute("/mail")({
  validateSearch: parseLaunch,
  beforeLoad: ({ search, location }) => {
    const agenda = location.pathname.replace(/\/+$/, "") === "/mail/calendar";
    throw redirect({
      to: "/",
      search: { ...search, open: agenda ? "calendar" : "mail" },
      replace: true,
    });
  },
});
