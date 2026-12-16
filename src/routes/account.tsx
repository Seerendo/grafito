import { createFileRoute, redirect } from "@tanstack/react-router";
import { parseLaunch } from "@/app/desktop-launch";

/** The account, as a window of the desktop (/account?section=… opens that section). */
export const Route = createFileRoute("/account")({
  validateSearch: parseLaunch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/", search: { ...search, open: "account" }, replace: true });
  },
});
