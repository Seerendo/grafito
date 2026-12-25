import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Opening } from "@/components/access/Journey";

/** Somebody of another instance comes to what was shared with them (server/federation/offers.ts). */
export const Route = createFileRoute("/federation/open")({
  validateSearch: z.object({
    home: z.string().max(80).catch(""),
    offer: z.string().max(80).catch(""),
  }),
  component: Open,
});

function Open() {
  return <Opening {...Route.useSearch()} />;
}
