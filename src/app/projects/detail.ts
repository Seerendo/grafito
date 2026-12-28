import { createContext, useContext, type ReactNode } from "react";

/** The detail of a package beside what lists it: which one it is, and how another is shown. */
export type Detail = {
  ref: string | null;
  /** Null takes it away. Where there is no room beside, it opens on its own page. */
  show: (ref: string | null) => void;
  /** The same detail, for what is over the page and has its own place for it: a dialog. */
  page?: (
    ref: string,
    doors: { onOpen: (ref: string) => void; onClose: () => void; onWhole: () => void },
  ) => ReactNode;
};
export const DetailContext = createContext<Detail>({ ref: null, show: () => undefined });
export const useDetail = () => useContext(DetailContext);
