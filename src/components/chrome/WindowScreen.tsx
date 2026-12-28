import type { ReactNode, Ref } from "react";

/**
 * The frame of a whole screen (mail, account, administration) inside a desktop window. Its
 * layout follows the window's width, not the browser's: the container the @-variants measure.
 */
export function WindowScreen({
  children,
  ref,
}: {
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      data-ui="window-screen"
      className="@container flex h-full min-h-0 flex-col bg-bg text-fg"
    >
      {children}
    </div>
  );
}
