import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Opening } from "@/components/access/Journey";

/**
 * Somebody of another instance comes to what was shared with them (server/federation/offers.ts),
 * to a document they found searching from there (server/federation/search.ts), to a conversation
 * they heard of (server/federation/news-door.ts), or to a calendar that they see from there
 * (server/federation/calendar-door.ts).
 */
export const Route = createFileRoute("/federation/open")({
  validateSearch: z.object({
    home: z.string().max(80).catch(""),
    offer: z.string().max(80).optional().catch(undefined),
    share: z.string().max(80).optional().catch(undefined),
    doc: z.string().max(80).optional().catch(undefined),
    conversation: z.string().max(80).optional().catch(undefined),
    calendar: z.string().max(80).optional().catch(undefined),
    day: z.string().max(10).optional().catch(undefined),
  }),
  component: Open,
});

function Open() {
  const { home, offer, share, doc, conversation, calendar, day } = Route.useSearch();
  const going =
    share && doc
      ? { item: { share, doc } }
      : conversation
        ? { conversation }
        : calendar
          ? { calendar: { id: calendar, day } }
          : { offer };
  return <Opening home={home} going={going} />;
}
