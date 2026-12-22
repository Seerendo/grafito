import { createFileRoute, redirect } from "@tanstack/react-router";
import { parseLaunch } from "@/app/desktop-launch";

/** The chat, as a window of the desktop: /chat?conversation=… */
export const Route = createFileRoute("/chat")({
  validateSearch: parseLaunch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/", search: { ...search, open: "chat" }, replace: true });
  },
});
