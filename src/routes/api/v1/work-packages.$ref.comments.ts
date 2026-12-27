import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { json } from "@/server/api";
import { tellPeople, tellWork } from "@/server/projects/package-news";
import { addComment } from "@/server/projects/package-parts";
import { packageId } from "@/server/projects/packages";
import { answer, bodyOf, openRest } from "@/server/projects/rest";
import { id, text } from "@/server/projects/shapes";

const commentShape = z.strictObject({
  body: text,
  replyTo: id.nullable().default(null),
  /** Ids of people told of it; only those who reach the package hear. */
  mentions: z.array(id).max(50).default([]),
});

/** POST /api/v1/work-packages/:ref/comments: a comment, or the answer to one (`replyTo`). */
export const Route = createFileRoute("/api/v1/work-packages/$ref/comments")({
  server: {
    handlers: {
      POST: ({ request, params }) =>
        answer(async () => {
          const context = await openRest(request);
          const data = await bodyOf(request, commentShape);
          const id = await packageId(context.sql, params.ref);
          const { projectId } = await addComment(context.sql, context.actor, id, data);
          tellWork(projectId, id);
          await tellPeople(context, id, "mention", data.mentions);
          await tellPeople(context, id, "comment", undefined, data.mentions);
          return json({ ok: true }, 201);
        }),
    },
  },
});
