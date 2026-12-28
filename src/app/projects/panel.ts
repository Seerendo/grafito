import { useState } from "react";

/** Whether the panel at the left is seen whole, as it was left in this browser. */
export function usePanel(key: string): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(key) !== "0";
    } catch {
      return true;
    }
  });
  return [
    on,
    (next) => {
      setOn(next);
      try {
        localStorage.setItem(key, next ? "1" : "0");
      } catch {
        // Without storage it lasts as long as the page.
      }
    },
  ];
}
