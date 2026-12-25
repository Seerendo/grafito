import type { ReactNode } from "react";

/** The card of the pages from before being inside. */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main data-ui="auth" className="grid min-h-dvh place-items-center bg-bg px-4 py-8 text-fg">
      <div data-ui="auth-card" className="w-full max-w-sm border border-line bg-surface p-6">
        {children}
      </div>
    </main>
  );
}
