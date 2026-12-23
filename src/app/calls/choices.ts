import { create } from "zustand";

/** What the person chose the last time: kept in this browser, for the next call. */
export type Choices = {
  mic: boolean;
  camera: boolean;
  micId?: string;
  cameraId?: string;
  speakerId?: string;
};

const KEY = "grafito.calls";

function read(): Choices {
  const choices: Choices = { mic: true, camera: true };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    for (const name of ["mic", "camera"] as const)
      if (typeof saved[name] === "boolean") choices[name] = saved[name];
    for (const name of ["micId", "cameraId", "speakerId"] as const)
      if (typeof saved[name] === "string") choices[name] = saved[name];
  } catch {
    // Nothing kept, or the browser does not let it.
  }
  return choices;
}

export const useChoices = create<Choices>(() =>
  typeof localStorage === "undefined" ? { mic: true, camera: true } : read(),
);

export function choose(change: Partial<Choices>): void {
  useChoices.setState(change);
  try {
    localStorage.setItem(KEY, JSON.stringify(useChoices.getState()));
  } catch {
    // Only for this time.
  }
}
