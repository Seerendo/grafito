import { useEffect } from "react";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { FailurePanel } from "@/components/ui/Failure";

/** What no window contained: the whole page. The detail goes to the console, not to the person. */
export function AppErrorComponent({ error, reset }: ErrorComponentProps) {
  useEffect(() => console.error(error), [error]);
  return (
    <main className="h-screen bg-bg text-fg">
      <FailurePanel error={error} onRetry={reset} />
    </main>
  );
}
