import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { AccessGate } from "@/components/access/AccessGate";
import { SharedItemScreen } from "@/components/share/ShareScreens";

export const Route = createFileRoute("/shared/$shareId")({
  /** `doc`: the one to open, of a folder. */
  validateSearch: z.object({ doc: z.string().max(80).optional().catch(undefined) }),
  component: SharedItem,
});

function SharedItem() {
  const { shareId } = Route.useParams();
  return (
    <AccessGate>
      <SharedItemScreen shareId={shareId} docId={Route.useSearch().doc} />
    </AccessGate>
  );
}
