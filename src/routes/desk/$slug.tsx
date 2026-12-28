import { createFileRoute } from "@tanstack/react-router";
import { Portal } from "@/components/desk/Portal";

/** The form of a queue of the service desk, without an account. */
export const Route = createFileRoute("/desk/$slug")({
  head: () => ({
    meta: [
      { name: "robots", content: "noindex" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: Desk,
});

function Desk() {
  const { slug } = Route.useParams();
  return <Portal key={slug} slug={slug} />;
}
