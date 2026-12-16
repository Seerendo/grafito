import type { ReactNode } from "react";

/**
 * The frame of a whole screen (mail, account, administration) inside a desktop window. Its
 * layout follows the window's width, not the browser's: the container the @-variants measure.
 */
export function WindowScreen({ children }: { children: ReactNode }) {
  return (
    <div data-ui="window-screen" className="@container flex h-full min-h-0 flex-col bg-bg text-fg">
      {children}
    </div>
  );
}
