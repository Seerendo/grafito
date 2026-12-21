import { createFileRoute, redirect } from "@tanstack/react-router";
import { parseLaunch } from "@/app/desktop-launch";

/** The calendar, as a window of the desktop: /calendar?view=month&date=2026-12-24. */
export const Route = createFileRoute("/calendar")({
  validateSearch: parseLaunch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/", search: { ...search, open: "calendar" }, replace: true });
  },
});
