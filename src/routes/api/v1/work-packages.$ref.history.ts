import { createFileRoute } from "@tanstack/react-router";
import { json } from "@/server/api";
import { noteReading } from "@/server/projects/door";
import { packageHistory } from "@/server/projects/package-parts";
import { packageId } from "@/server/projects/packages";
import { answer, openRest, paramsOf } from "@/server/projects/rest";
import { ProjectError } from "@/server/projects/access";

/** GET /api/v1/work-packages/:ref/history: 50 at a time, the latest first; `before`, the next ones. */
export const Route = createFileRoute("/api/v1/work-packages/$ref/history")({
  server: {
    handlers: {
      GET: ({ request, params }) =>
        answer(async () => {
          const context = await openRest(request);
          const before = paramsOf(request, ["before"]).get("before");
          if (before !== null && !/^[1-9]\d{0,15}$/.test(before))
            throw new ProjectError("before es el id de una entrada.", "invalid", [
              { field: "before", message: "Un número entero." },
            ]);
          const id = await packageId(context.sql, params.ref);
          const { projectId, ...found } = await packageHistory(
            context.sql,
            context.actor,
            id,
            before === null ? undefined : Number(before),
          );
          await noteReading(context, projectId);
          return json(found);
        }),
    },
  },
});
