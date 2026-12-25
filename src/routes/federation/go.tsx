import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { AccessGate } from "@/components/access/AccessGate";
import { Departure } from "@/components/access/Journey";

/** Another instance sends its visitor to sign in here (server/federation/visits.ts). */
export const Route = createFileRoute("/federation/go")({
  validateSearch: z.object({
    to: z.string().max(80).catch(""),
    state: z.string().max(80).catch(""),
    nonce: z.string().max(80).catch(""),
  }),
  component: Go,
});

function Go() {
  return (
    <AccessGate>
      <Departure {...Route.useSearch()} />
    </AccessGate>
  );
}
