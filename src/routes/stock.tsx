import { createFileRoute, redirect } from "@tanstack/react-router";
import { parseLaunch } from "@/app/desktop-launch";

/** The stock, as a window of the desktop. */
export const Route = createFileRoute("/stock")({
  validateSearch: parseLaunch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/", search: { ...search, open: "stock" }, replace: true });
  },
});
