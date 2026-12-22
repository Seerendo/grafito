import { lazy, Suspense, useState, type MouseEvent } from "react";

const EmojiPicker = lazy(() => import("./EmojiPicker"));

/** The emoji picker for a place: `open` it from a button, and put `element` somewhere. */
export function useEmojiPicker(label: string) {
  const [open, setOpen] = useState<{ at: DOMRect; pick: (emoji: string) => void } | null>(null);
  return {
    open: (event: MouseEvent, pick: (emoji: string) => void) =>
      setOpen({ at: event.currentTarget.getBoundingClientRect(), pick }),
    close: () => setOpen(null),
    element: open ? (
      <Suspense fallback={null}>
        <EmojiPicker
          at={open.at}
          label={label}
          onClose={() => setOpen(null)}
          onPick={(emoji) => {
            setOpen(null);
            open.pick(emoji);
          }}
        />
      </Suspense>
    ) : null,
  };
}
