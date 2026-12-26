import type { PeopleEffects } from "@/server/federation/peers";
import type { CalendarParts } from "@/server/federation/calendar-door";
import type { NewsParts } from "@/server/federation/news-door";
import type { SearchParts } from "@/server/federation/search-door";
import { calendarAnswerOf } from "@/domain/federation/calendars";
import { talksOf } from "@/domain/federation/news";
import { RESULTS, VAULTS_WAIT_MS } from "@/domain/federation/search";
import { revokeUser } from "@/server/lease";

/** What the federation asks of the rest of Grafito about people (federation/peers.ts). */
export const peopleEffects: PeopleEffects = {
  cut: revokeUser,
  async opened(sql, items) {
    if (!items.length) return [];
    const { openOutside } = await import("@/server/classification");
    return openOutside(sql, items);
  },
  async reads(sql, userId, { share, doc }) {
    const { readableShared } = await import("@/server/share");
    const [item] = await sql<{ owner_id: string }>`
      select owner_id from share_item where id = ${share}
    `;
    return item ? ((await readableShared(sql, userId)).get(item.owner_id)?.(doc) ?? null) : null;
  },
  async tell(sql, { userId, ...rest }) {
    const { notice } = await import("@/server/notices");
    await notice(sql, { ...rest, actorId: "", people: [userId] });
  },
  async talk(sql, from, to) {
    const [{ openDirect, ChatError }, { readPermissionGrants, allows }, { tell }] =
      await Promise.all([
        import("@/server/chat"),
        import("@/server/profile"),
        import("@/server/chat-hub"),
      ]);
    if (!allows(await readPermissionGrants(sql, from), "chat.use")) return null;
    try {
      const conversationId = await openDirect(sql, { id: from, name: "" }, to);
      tell({ people: [from] }, { type: "conversation", conversationId });
      return conversationId;
    } catch (error) {
      if (error instanceof ChatError) return null;
      throw error;
    }
  },
  async talks(sql, userId, conversationId) {
    const { conversationFor } = await import("@/server/chat");
    return conversationFor(sql, userId, conversationId).then(
      () => true,
      () => false,
    );
  },
  async schedule(sql, from, to, { id, access }) {
    const [{ CalendarError, giveCalendar }, { readPermissionGrants, allows }] = await Promise.all([
      import("@/server/calendar"),
      import("@/server/profile"),
    ]);
    const may = await Promise.all([from, to].map((who) => readPermissionGrants(sql, who)));
    if (!may.every((one) => allows(one, "calendar.use"))) return null;
    return giveCalendar(sql, from, id, { id: to, access }).catch((error: unknown) => {
      if (error instanceof CalendarError) return null;
      throw error;
    });
  },
  async schedules(sql, userId, calendarId) {
    const [{ calendarFor }, { readPermissionGrants, allows }] = await Promise.all([
      import("@/server/calendar"),
      import("@/server/profile"),
    ]);
    if (!allows(await readPermissionGrants(sql, userId), "calendar.use")) return false;
    return calendarFor(sql, userId, calendarId, "read").then(
      () => true,
      () => false,
    );
  },
};

/** The calendars that somebody of another instance has here, and what is in them those days. */
export const calendarsForGuest: CalendarParts["look"] = async (sql, userId, { from, to }) => {
  const [{ calendarsOf }, { readEvents }, { readPermissionGrants, allows }] = await Promise.all([
    import("@/server/calendar"),
    import("@/server/calendar-events"),
    import("@/server/profile"),
  ]);
  if (!allows(await readPermissionGrants(sql, userId), "calendar.use")) return "refused";
  const calendars = await calendarsOf(sql, userId);
  const { events, more } = await readEvents(
    sql,
    calendars.map((one) => one.id),
    from,
    to,
  );
  return calendarAnswerOf(calendars, events, more);
};

/** What somebody of another instance has unread in the chat of here. */
export const newsForGuest: NewsParts["talks"] = async (sql, userId) => {
  const [{ listConversations }, { readPermissionGrants, allows }] = await Promise.all([
    import("@/server/chat"),
    import("@/server/profile"),
  ]);
  if (!allows(await readPermissionGrants(sql, userId), "chat.use")) return [];
  return talksOf(await listConversations(sql, userId));
};

/** What somebody of another instance finds here: what they would find if they came in. */
export const searchForGuest: SearchParts["search"] = async (sql, userId, q) => {
  const [{ searchShared }, { readUserProfile, allows }, { grafenoSearchUp }] = await Promise.all([
    import("@/server/index/shared-search"),
    import("@/server/profile"),
    import("@/server/index/grafeno-text"),
  ]);
  if (!allows(await readUserProfile(sql, userId), "notes.read")) return "refused";
  if (!(await grafenoSearchUp())) return "unavailable";
  const found = await searchShared(sql, userId, q, { limit: RESULTS, waitMs: VAULTS_WAIT_MS });
  return found.down ? "unavailable" : found;
};
