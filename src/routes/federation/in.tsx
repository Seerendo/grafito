import { createFileRoute } from "@tanstack/react-router";
import { Arrival } from "@/components/access/Journey";

/** Back from the other instance, with who they are after the # (server/federation/visits.ts). */
export const Route = createFileRoute("/federation/in")({ component: Arrival });
