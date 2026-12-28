import { create } from "zustand";
import { countLabel, noticeText, type Notice } from "@/domain/notices";
import { useDesktopWindows } from "@/app/desktop-windows";
import { intl, t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { noticeClear, noticeList, noticeOpen } from "@/server/notices.functions";

/**
 * The bell of the taskbar: how many notices are unread, which arrives with the connection of the
 * chat (app/chat/live.ts), and the last ones, asked for when it is opened.
 */

type State = {
  unread: number;
  /** Null until the bell is opened. */
  list: Notice[] | null;
  /** On screen for a moment. */
  fresh: Notice[];
};

export const useNotices = create<State>(() => ({ unread: 0, list: null, fresh: [] }));

const FRESH_MS = 7000;

export const saysNotice = (notice: Notice) => {
  const { text, values } = noticeText(notice, (at) =>
    new Date(at).toLocaleString(intl(), { dateStyle: "medium", timeStyle: "short" }),
  );
  return t(text, values);
};

export { countLabel };

export const setUnreadNotices = (unread: number) => useNotices.setState({ unread });

export function hideNotice(id: string): void {
  useNotices.setState((state) => ({ fresh: state.fresh.filter((item) => item.id !== id) }));
}

/** One more. `quiet` when it is on screen in another way already. */
export function takeNotice(notice: Notice, quiet: boolean): void {
  useNotices.setState((state) => ({
    unread: state.unread + 1,
    list: state.list ? [notice, ...state.list.filter((item) => item.id !== notice.id)] : null,
    fresh: quiet ? state.fresh : [...state.fresh.slice(-2), notice],
  }));
  if (!quiet) setTimeout(() => hideNotice(notice.id), FRESH_MS);
}

export async function loadNotices(): Promise<void> {
  const answer = await noticeList().catch(() => null);
  if (answer) useNotices.setState({ list: answer.notices, unread: 0, fresh: [] });
  else useNotices.setState((state) => ({ list: state.list ?? [] }));
}

export async function openNotice(notice: Notice): Promise<void> {
  hideNotice(notice.id);
  const answer = await noticeOpen({ data: { id: notice.id } }).catch(() => null);
  if (answer?.view) {
    const windows = useDesktopWindows.getState();
    const id = windows.open(answer.view);
    windows.setView(id, answer.view);
  } else if (answer?.href) window.open(answer.href, "_blank", "noopener");
  else toast(t("Eso ya no está compartido contigo."), "danger");
}

export async function clearAll(): Promise<void> {
  if (await noticeClear().catch(() => null)) useNotices.setState({ list: [], unread: 0 });
}

export const forgetNotices = () => useNotices.setState({ unread: 0, list: null, fresh: [] });
