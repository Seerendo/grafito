/** Written by vite.config.ts, the same in the pages and in the server of one build. */
declare const __GRAFITO_BUILD__: string;

/** Which build this code is of. Without a build (the tests), none. */
export const BUILD = typeof __GRAFITO_BUILD__ === "string" ? __GRAFITO_BUILD__ : "";
