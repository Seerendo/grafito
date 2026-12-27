import { createFileRoute } from "@tanstack/react-router";

/** People of other instances read here the calendars they have (server/federation/calendar-door.ts). */
async function door({ request }: { request: Request }) {
  const [{ calendarDoor }, { calendarsForGuest }, { redisCount }, { requestIp }, { getSql }] =
    await Promise.all([
      import("@/server/federation/calendar-door"),
      import("@/server/visits"),
      import("@/server/redis"),
      import("@/server/audit"),
      import("@/lib/db"),
    ]);
  return calendarDoor(request, requestIp(request), getSql, {
    look: calendarsForGuest,
    count: (name) => redisCount(name, 60),
  });
}

export const Route = createFileRoute("/api/federation/calendar")({
  server: { handlers: { OPTIONS: door, POST: door } },
});
