import { createFileRoute, redirect } from "@tanstack/react-router";
import { parseLaunch } from "@/app/desktop-launch";

/** Salud, as a window of the desktop. */
export const Route = createFileRoute("/clinic")({
  validateSearch: parseLaunch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/", search: { ...search, open: "clinic" }, replace: true });
  },
});
