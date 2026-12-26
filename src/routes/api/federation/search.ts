import { createFileRoute } from "@tanstack/react-router";

/** People of other instances search here (server/federation/search-door.ts). */
async function door({ request }: { request: Request }) {
  const [{ searchDoor }, { searchForGuest }, { redisCount }, { requestIp }, { getSql }] =
    await Promise.all([
      import("@/server/federation/search-door"),
      import("@/server/visits"),
      import("@/server/redis"),
      import("@/server/audit"),
      import("@/lib/db"),
    ]);
  return searchDoor(request, requestIp(request), getSql, {
    search: searchForGuest,
    count: (name) => redisCount(name, 60),
  });
}

export const Route = createFileRoute("/api/federation/search")({
  server: { handlers: { OPTIONS: door, POST: door } },
});
