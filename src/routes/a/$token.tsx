import { createFileRoute } from "@tanstack/react-router";
import { PublicAppScreen } from "@/components/vault/PublicApp";

/** A published application, to be used without an account. */
export const Route = createFileRoute("/a/$token")({
  head: () => ({ meta: [{ name: "robots", content: "noindex" }] }),
  component: PublicApp,
});

function PublicApp() {
  const { token } = Route.useParams();
  return <PublicAppScreen key={token} token={token} />;
}
