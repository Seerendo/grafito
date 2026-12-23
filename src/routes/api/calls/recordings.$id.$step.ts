import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { apiError, failure, json } from "@/server/api";
import { PART_SIZE } from "@/server/blobs";
import { recordingFor, takeBeat, takeEnd, takePart } from "@/server/call-recordings";
import { callVault } from "@/server/call-storage";
import { CallError } from "@/server/calls";

/**
 * /api/calls/recordings/<id>/… is only for the recorder (docker/call-recorder), with the word it
 * was given for that one recording: PUT parts?n=1, POST beat every 10 s and POST end.
 */

const count = z.number().int().min(0);
const beat = z.object({ bytes: count, ms: count });
const end = beat.extend({ broken: z.boolean().default(false) });

async function answer(
  request: Request,
  { id, step }: { id: string; step: string },
): Promise<Response> {
  try {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const row = await recordingFor(sql, id, request.headers.get("authorization"));
    if (!row) return apiError(403, "Esa grabación no es tuya.");
    if (request.method === "PUT" && step === "parts") {
      if (Number(request.headers.get("content-length") ?? Infinity) > PART_SIZE)
        return apiError(413, "La parte es demasiado grande.");
      const bytes = new Uint8Array(await request.arrayBuffer());
      await takePart(sql, row, Number(new URL(request.url).searchParams.get("n")), bytes);
      return json({ ok: true });
    }
    if (request.method === "POST" && step === "beat") {
      const said = beat.safeParse(await request.json());
      if (!said.success) return apiError(400, "Se espera { bytes, ms }.");
      return json({ stop: (await takeBeat(sql, row, said.data, callVault)) ?? "" });
    }
    if (request.method === "POST" && step === "end") {
      const said = end.safeParse(await request.json());
      if (!said.success) return apiError(400, "Se espera { bytes, ms, broken }.");
      // Putting a long file together takes a while, and the recorder has nothing to wait for.
      void takeEnd(sql, row, said.data, callVault).catch((error: unknown) =>
        console.error("[calls]", error),
      );
      return json({ ok: true });
    }
    return apiError(404, "No existe.");
  } catch (error) {
    if (error instanceof CallError) return apiError(400, error.message);
    return failure(error);
  }
}

export const Route = createFileRoute("/api/calls/recordings/$id/$step")({
  server: {
    handlers: {
      PUT: ({ request, params }) => answer(request, params),
      POST: ({ request, params }) => answer(request, params),
    },
  },
});
