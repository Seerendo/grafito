import { createFileRoute, redirect } from "@tanstack/react-router";

/** The administration, as a window of the desktop. */
export const Route = createFileRoute("/admin")({
  beforeLoad: () => {
    throw redirect({ to: "/", search: { open: "admin" }, replace: true });
  },
});
