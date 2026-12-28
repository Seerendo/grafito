import { useDesktopWindows } from "@/app/desktop-windows";

/** The settings common to every project, in the administration: all of them, or one part. */
export function openProjectSettings(part = ""): void {
  const windows = useDesktopWindows.getState();
  const view = { kind: "admin", projects: part } as const;
  // One that was open comes to the front as it was: it is told where to go.
  windows.setView(windows.open(view), view);
}
