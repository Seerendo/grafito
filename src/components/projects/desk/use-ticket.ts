import { useEffect, useState } from "react";
import { deskTicket } from "@/server/desk.functions";
import type { Ticket } from "@/server/desk/tickets";

/** What a package has as a ticket, or null. `stamp`: another, and it is read again. */
export function useTicket(packageId: string | undefined, stamp: unknown): Ticket | null {
  const [found, setFound] = useState<{ of: string; ticket: Ticket | null } | null>(null);
  useEffect(() => {
    if (!packageId) return;
    let live = true;
    void deskTicket({ data: { packageId } })
      .catch(() => null)
      .then((answer) => {
        if (live && answer?.ok) setFound({ of: packageId, ticket: answer.ticket });
      });
    return () => {
      live = false;
    };
  }, [packageId, stamp]);
  return found && found.of === packageId ? found.ticket : null;
}
