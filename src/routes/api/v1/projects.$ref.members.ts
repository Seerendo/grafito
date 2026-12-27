import { createFileRoute } from "@tanstack/react-router";
import { json } from "@/server/api";
import { noteReading } from "@/server/projects/door";
import { membersOf, peopleIn } from "@/server/projects/members";
import { projectId } from "@/server/projects/projects";
import { answer, openRest, paramsOf } from "@/server/projects/rest";

/**
 * GET /api/v1/projects/:ref/members: who was given the project (people, teams, organizations, with
 * their role) and every person that takes part through them. Members change in the interface.
 */
export const Route = createFileRoute("/api/v1/projects/$ref/members")({
  server: {
    handlers: {
      GET: ({ request, params }) =>
        answer(async () => {
          const context = await openRest(request);
          paramsOf(request, []);
          const id = await projectId(context.sql, params.ref);
          const people = await peopleIn(context.sql, context.actor, id);
          const members = await membersOf(context.sql, id);
          await noteReading(context, id);
          return json({ members, people });
        }),
    },
  },
});
