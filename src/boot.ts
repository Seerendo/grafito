import { federationMode } from "./domain/federation/mode.ts";

/**
 * Runs when the built server starts, before any request (a Nitro plugin, vite.config.ts). A
 * mistyped FEDERATION_MODE stops it here with a message, instead of running as something else.
 */
export default function boot(): void {
  try {
    federationMode(process.env.FEDERATION_MODE);
  } catch (error) {
    console.error(`[grafito] ${(error as Error).message}`);
    process.exit(1);
  }
}
