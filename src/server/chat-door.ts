import type { Sql } from "@/lib/db";
import { apiError } from "@/server/api";
import { ChatError, conversationFor, requirePosting, type Found } from "@/server/chat";

/** For the routes of files: the conversation, or the answer that says it is not theirs. */
export async function requireConversation(
  sql: Sql,
  userId: string,
  id: string,
  /** To send a file in it, not only to read it. */
  attaching = false,
): Promise<Found> {
  try {
    const found = await conversationFor(sql, userId, id);
    if (attaching) requirePosting(found, true);
    return found;
  } catch (error) {
    throw error instanceof ChatError ? apiError(403, error.message) : error;
  }
}
