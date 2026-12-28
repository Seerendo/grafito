import { createFileRoute } from "@tanstack/react-router";

/** People of other instances read here the packages cited there (server/federation/work-door.ts). */
async function door({ request }: { request: Request }) {
  const [{ workDoor }, { workForGuest }, { redisCount }, { requestIp }, { getSql }] =
    await Promise.all([
      import("@/server/federation/work-door"),
      import("@/server/visits"),
      import("@/server/redis"),
      import("@/server/audit"),
      import("@/lib/db"),
    ]);
  return workDoor(request, requestIp(request), getSql, {
    packages: workForGuest,
    count: (name) => redisCount(name, 60),
  });
}

export const Route = createFileRoute("/api/federation/work")({
  server: { handlers: { OPTIONS: door, POST: door } },
});
