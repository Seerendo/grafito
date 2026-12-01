import { useEffect, useState } from "react";
import { mailThread } from "@/server/mailbox.functions";

/** The conversation a message belongs to, oldest first (only itself when it has none). */
export type ThreadItem = Extract<
  Awaited<ReturnType<typeof mailThread>>,
  { ok: true }
>["messages"][number];

export function useThread(id: string): ThreadItem[] {
  const [items, setItems] = useState<ThreadItem[]>([]);
  useEffect(() => {
    let alive = true;
    void mailThread({ data: { id } })
      .then((answer) => alive && answer.ok && setItems(answer.messages))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id]);
  return items;
}
