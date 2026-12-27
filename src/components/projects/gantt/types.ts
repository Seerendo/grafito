import type { DaySpan, GanttZoom, LinkType } from "@/domain/projects/gantt";

export type GanttRow = {
  id: string;
  parentId: string | null;
  /** What people call it: «WEB-12». */
  code: string;
  title: string;
  kind: "task" | "summary" | "milestone";
  mode: "auto" | "manual";
  /** Days as written, the finish included. Null: it is not planned. */
  start: string | null;
  finish: string | null;
  notBefore: string | null;
  deadline: string | null;
  baseline: DaySpan | null;
  /** Working days of its calendar. */
  days: number | null;
  float: number | null;
  /** From 0 to 100. */
  progress: number | null;
  critical: boolean;
  blocked: boolean;
  done: boolean;
  /** It has children that did not come yet: they are asked for when the branch is opened. */
  hasChildren?: boolean;
  /** What this person may change of it now, as the server says. */
  movable: boolean;
  resizable: boolean;
};

export type GanttLink = {
  id: string;
  from: string;
  to: string;
  type: LinkType;
  /** Positive: it waits. Negative: it goes ahead. */
  lag: number;
  lagUnit: "working" | "calendar";
  critical: boolean;
};

/** What a person asks for. The engine decides the dates that come out of it. */
export type GanttProposal =
  | {
      kind: "dates";
      id: string;
      /** Of an automatic package. Null: without that limit. */
      notBefore?: string | null;
      /** Of a manual one. Alone, its duration stays. */
      start?: string;
      finish?: string;
      /** Where it started when its end was pulled: its length is counted from there. */
      since?: string;
    }
  | {
      kind: "link";
      from: string;
      to: string;
      type: LinkType;
      lag: number;
      lagUnit: GanttLink["lagUnit"];
    }
  | { kind: "unlink"; id: string };

export type GanttProps = {
  /** Its name for a screen reader. */
  label: string;
  /** In the order of the project; each branch takes its own. */
  rows: readonly GanttRow[];
  links: readonly GanttLink[];
  /** Today in the zone of the project. */
  today: string;
  zoom: GanttZoom;
  onZoom: (zoom: GanttZoom) => void;
  closed: ReadonlySet<string>;
  onToggle: (id: string, open: boolean) => void;
  onOpen: (id: string) => void;
  /**
   * The bar waits where it was left until this ends. Null: look at the rows, whatever was
   * decided. A text: why it was refused.
   */
  onChange?: (proposal: GanttProposal) => Promise<string | null>;
  /** Shades the days nobody works. By default, Saturday and Sunday. */
  isWorking?: (date: string) => boolean;
};
