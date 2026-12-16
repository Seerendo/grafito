import { version } from "../../package.json";

/**
 * The version of this build (package.json), the same as its release tag. Only for callers who
 * signed in and for the log: /api/health answers anyone and says nothing about the installation.
 */
export const APP_VERSION: string = version;
