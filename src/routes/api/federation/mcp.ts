import { createFileRoute } from "@tanstack/react-router";

/** Assistants of people of other instances read here (server/federation/agent-door.ts). */
async function door({ request }: { request: Request }) {
  const [{ agentDoor }, { answerAgent }, { redisCount }, { requestIp }, { getSql }] =
    await Promise.all([
      import("@/server/federation/agent-door"),
      import("@/server/mcp/visitor"),
      import("@/server/redis"),
      import("@/server/audit"),
      import("@/lib/db"),
    ]);
  const ip = requestIp(request);
  return agentDoor(request, ip, getSql, {
    answer: (sql, who, body) =>
      answerAgent(sql, who, body, { ip, language: request.headers.get("accept-language") }),
    count: (name) => redisCount(name, 60),
  });
}

export const Route = createFileRoute("/api/federation/mcp")({
  server: { handlers: { POST: door, GET: door, DELETE: door } },
});
