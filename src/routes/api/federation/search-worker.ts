import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { WORKER_CODE } from "@/domain/federation/search";
import { federationMode } from "@/domain/federation/mode";

/**
 * GET ?to=…: the worker that asks another instance. Its headers, and not those of the page, let
 * it talk to that address. Whoever has the id of an instance knows of it already.
 */
export const Route = createFileRoute("/api/federation/search-worker")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const none = () => new Response(null, { status: 404 });
        const to = z.uuid().safeParse(new URL(request.url).searchParams.get("to")).data;
        if (!to || federationMode(process.env.FEDERATION_MODE) === "standalone") return none();
        const [{ searchAddress }, { getSql }] = await Promise.all([
          import("@/server/federation/search"),
          import("@/lib/db"),
        ]);
        const address = await searchAddress(await getSql(), to);
        if (!address) return none();
        return new Response(WORKER_CODE, {
          headers: {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": `default-src 'none'; connect-src ${address}`,
          },
        });
      },
    },
  },
});
