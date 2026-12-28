import { createFileRoute } from "@tanstack/react-router";
import { Confirm } from "@/components/desk/Confirm";

/** The link that confirms the address of a request. */
export const Route = createFileRoute("/desk/c/$token")({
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
  return <Confirm key={token} token={token} />;
}
