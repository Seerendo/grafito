import { lazy, Suspense, useState, type MouseEvent } from "react";
import { Contained } from "@/components/ui/Failure";

const EmojiPicker = lazy(() => import("./EmojiPicker"));

type Open = { from: HTMLElement; at: DOMRect; pick: (emoji: string) => void };

/**
 * The emoji picker for a place: `open` it from a button, which closes it too, and put `element`
 * somewhere.
 */
export function useEmojiPicker(label: string) {
  const [open, setOpen] = useState<Open | null>(null);
  return {
    open: (event: MouseEvent, pick: (emoji: string) => void) => {
      const from = event.currentTarget as HTMLElement;
      const at = from.getBoundingClientRect();
      setOpen((current) => (current?.from === from ? null : { from, at, pick }));
    },
    close: () => setOpen(null),
    element: open ? (
      <Contained onFail={() => setOpen(null)}>
        <Suspense fallback={null}>
          <EmojiPicker
            key={`${open.at.x}:${open.at.y}`}
            from={open.from}
            at={open.at}
            label={label}
            onClose={() => setOpen(null)}
            onPick={(emoji) => {
              setOpen(null);
              open.pick(emoji);
            }}
          />
        </Suspense>
      </Contained>
    ) : null,
  };
}
