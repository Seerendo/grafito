import { createFileRoute, redirect } from "@tanstack/react-router";
import { parseLaunch } from "@/app/desktop-launch";

/** The projects, as a window of the desktop: /projects?project=MPI is the link that is shared. */
export const Route = createFileRoute("/projects")({
  validateSearch: parseLaunch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/", search: { ...search, open: "projects" }, replace: true });
  },
});
