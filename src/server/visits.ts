import type { PeopleEffects } from "@/server/federation/peers";
import { revokeUser } from "@/server/lease";

/** What ends with the visit of somebody of another instance (federation/peers.ts). */
export const peopleEffects: PeopleEffects = { cut: revokeUser };
