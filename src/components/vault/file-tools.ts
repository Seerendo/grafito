import { createContext } from "react";

/**
 * Where the heading of a document leaves room for the buttons of its file (size, editor,
 * download): the viewer draws them there, so they do not take a row of their own.
 */
export const FileToolsSlot = createContext<HTMLElement | null>(null);
