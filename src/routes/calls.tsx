import { createFileRoute, redirect } from "@tanstack/react-router";
import { parseLaunch } from "@/app/desktop-launch";

/** The video calls, as a window of the desktop: /calls?call=… is the link that is shared. */
export const Route = createFileRoute("/calls")({
  validateSearch: parseLaunch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/", search: { ...search, open: "calls" }, replace: true });
  },
});
