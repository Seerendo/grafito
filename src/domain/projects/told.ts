import type { NoticeKind } from "@/domain/notices";

/** What a person is told of their work, in classes they choose about: the bell, the mail or nothing. */

export const WORK_NOTICES = [
  "assigned",
  "mentions",
  "comments",
  "state",
  "approvals",
  "dates",
  "due",
  "blocked",
  "rules",
] as const;
export type WorkNotice = (typeof WORK_NOTICES)[number];

export const MAILS = ["none", "now", "daily"] as const;
export type MailWay = (typeof MAILS)[number];
export type NoticeChoice = { bell: boolean; mail: MailWay };
export type NoticeChoices = Record<WorkNotice, NoticeChoice>;

const CLASS: Partial<Record<NoticeKind, WorkNotice>> = {
  "work-assigned": "assigned",
  mention: "mentions",
  comment: "comments",
  "work-state": "state",
  "work-approval": "approvals",
  "work-approved": "approvals",
  "work-rejected": "approvals",
  "work-planned": "dates",
  "work-dates": "dates",
  "work-due": "due",
  "work-due-many": "due",
  "work-late": "due",
  "work-late-many": "due",
  "work-blocked": "blocked",
  "work-free": "blocked",
  "work-rule": "rules",
};
/** Null: it is not chosen about, and always rings. */
export const classOf = (kind: NoticeKind): WorkNotice | null => CLASS[kind] ?? null;

export const DEFAULT_CHOICE: NoticeChoice = { bell: true, mail: "none" };

export function choicesFrom(
  rows: readonly { kind: string; bell: boolean; mail: string }[],
): NoticeChoices {
  const saved = new Map(rows.map((row) => [row.kind, row]));
  return Object.fromEntries(
    WORK_NOTICES.map((kind) => {
      const row = saved.get(kind);
      return [
        kind,
        row
          ? { bell: row.bell, mail: MAILS.find((way) => way === row.mail) ?? "none" }
          : { ...DEFAULT_CHOICE },
      ];
    }),
  ) as NoticeChoices;
}

/** The hour of the day from which the summary goes. */
export const SUMMARY_HOUR = 7;
