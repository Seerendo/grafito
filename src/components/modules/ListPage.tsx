import type { ReactNode } from "react";

/** A list of a module: what is done with it on top, and its table on all the rest of the window. */
export function ListPage({
  tools,
  children,
  foot,
}: {
  tools: ReactNode;
  children: ReactNode;
  foot?: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line p-3">
        {tools}
      </div>
      <div className="min-h-0 flex-1">{children}</div>
      {foot}
    </div>
  );
}

/** What a list says instead of its rows. */
export const Said = ({ children }: { children: ReactNode }) => (
  <div className="p-4">{children}</div>
);
