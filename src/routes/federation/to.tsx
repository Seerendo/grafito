import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { AccessGate } from "@/components/access/AccessGate";
import { Leaving } from "@/components/access/Journey";

/** To something shared at another instance (server/federation/references.ts). */
export const Route = createFileRoute("/federation/to")({
  validateSearch: z.object({
    instance: z.string().max(80).catch(""),
    offer: z.string().max(80).catch(""),
  }),
  component: To,
});

function To() {
  return (
    <AccessGate>
      <Leaving {...Route.useSearch()} />
    </AccessGate>
  );
}
