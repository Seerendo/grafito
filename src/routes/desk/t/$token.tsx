import { createFileRoute } from "@tanstack/react-router";
import { TicketPage } from "@/components/desk/TicketPage";

/** One request, by the link of who asked. */
export const Route = createFileRoute("/desk/t/$token")({
  head: () => ({
    meta: [
      { name: "robots", content: "noindex" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: Desk,
});

function Desk() {
  const { token } = Route.useParams();
  return <TicketPage key={token} token={token} />;
}
