import { createContext, useContext } from "react";

/** The detail of a package beside what lists it: which one it is, and how another is shown. */
export type Detail = {
  ref: string | null;
  /** Null takes it away. Where there is no room beside, it opens on its own page. */
  show: (ref: string | null) => void;
};
export const DetailContext = createContext<Detail>({ ref: null, show: () => undefined });
export const useDetail = () => useContext(DetailContext);
