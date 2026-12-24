import { createFileRoute } from "@tanstack/react-router";

/** POST /api/federation/v1/…: what the nodes of a Hub call (docs/FEDERATION-DESIGN.md). */
export const Route = createFileRoute("/api/federation/v1/$action")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const [{ federationDoor }, { getSql }] = await Promise.all([
          import("@/server/federation/door"),
          import("@/lib/db"),
        ]);
        return federationDoor(request, params.action, getSql);
      },
    },
  },
});
