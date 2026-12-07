import { createFileRoute } from "@tanstack/react-router";
import { json } from "@/server/api";

/**
 * GET /api/health answers 200 while the server runs and reaches its database, 503 otherwise.
 * Container health checks call it (docker-compose.yml), so it needs no session, does as little
 * as it can and says nothing about the installation.
 */
export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: async () => {
        try {
          const { getSql } = await import("@/lib/db");
          const sql = await getSql();
          await sql`select 1`;
          return json({ status: "ok" });
        } catch {
          return json({ status: "unavailable" }, 503);
        }
      },
    },
  },
});
