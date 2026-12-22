import { useDesktopWindows } from "@/app/desktop-windows";

/** Bring the chat up, at a conversation when one is given. */
export function openChat(conversation?: string): void {
  const windows = useDesktopWindows.getState();
  const id = windows.open({ kind: "chat", ...(conversation ? { conversation } : {}) });
  if (conversation) windows.setView(id, { kind: "chat", conversation });
}
