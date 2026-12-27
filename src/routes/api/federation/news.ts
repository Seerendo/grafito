import { createFileRoute } from "@tanstack/react-router";

/** People of other instances hear here what is new for them (server/federation/news-door.ts). */
async function door({ request }: { request: Request }) {
  const [
    { newsDoor },
    { newsForGuest, ringsForGuest },
    { follow },
    { redisCount },
    { requestIp },
    { getSql },
    { declineCall },
  ] = await Promise.all([
    import("@/server/federation/news-door"),
    import("@/server/visits"),
    import("@/server/chat-hub"),
    import("@/server/redis"),
    import("@/server/audit"),
    import("@/lib/db"),
    import("@/server/calls"),
  ]);
  return newsDoor(request, requestIp(request), getSql, {
    talks: newsForGuest,
    rings: ringsForGuest,
    decline: declineCall,
    follow,
    count: (name) => redisCount(name, 60),
  });
}

export const Route = createFileRoute("/api/federation/news")({
  server: { handlers: { OPTIONS: door, POST: door } },
});
