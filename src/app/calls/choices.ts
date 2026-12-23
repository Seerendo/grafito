import { create } from "zustand";

/** What the person chose the last time: kept in this browser, for the next call. */
export type Choices = {
  mic: boolean;
  camera: boolean;
  micId?: string;
  cameraId?: string;
  speakerId?: string;
  view: View;
};

/** How the people are placed: whatever suits how many they are, all alike, or who speaks large. */
export type View = "auto" | "grid" | "speaker";
const VIEWS: readonly unknown[] = ["auto", "grid", "speaker"] satisfies View[];

const KEY = "grafito.calls";
const FIRST: Choices = { mic: true, camera: true, view: "auto" };

function read(): Choices {
  const choices: Choices = { ...FIRST };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    for (const name of ["mic", "camera"] as const)
      if (typeof saved[name] === "boolean") choices[name] = saved[name];
    for (const name of ["micId", "cameraId", "speakerId"] as const)
      if (typeof saved[name] === "string") choices[name] = saved[name];
    if (VIEWS.includes(saved.view)) choices.view = saved.view as View;
  } catch {
    // Nothing kept, or the browser does not let it.
  }
  return choices;
}

export const useChoices = create<Choices>(() =>
  typeof localStorage === "undefined" ? FIRST : read(),
);

export function choose(change: Partial<Choices>): void {
  useChoices.setState(change);
  try {
    localStorage.setItem(KEY, JSON.stringify(useChoices.getState()));
  } catch {
    // Only for this time.
  }
}
