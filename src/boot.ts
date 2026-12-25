import { hubProfile } from "./domain/federation/light.ts";
import { federationMode } from "./domain/federation/mode.ts";

/**
 * Runs when the built server starts, before any request (a Nitro plugin, vite.config.ts). A
 * mistyped FEDERATION_MODE or FEDERATION_HUB_PROFILE stops it here with a message, instead of running as something else.
 *
 * A node must call its Hub also after a restart that nobody visits, and the background loops
 * start with the first request (start.ts): this makes it.
 */
export default function boot(): void {
  try {
    hubProfile(process.env.FEDERATION_HUB_PROFILE);
    if (federationMode(process.env.FEDERATION_MODE) === "node") wake(20);
  } catch (error) {
    console.error(`[grafito] ${(error as Error).message}`);
    process.exit(1);
  }
}

function wake(tries: number): void {
  const port = process.env.NITRO_PORT || process.env.PORT || "3000";
  const timer = setTimeout(() => {
    fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(10_000) }).catch(
      () => tries > 1 && wake(tries - 1),
    );
  }, 1_000);
  timer.unref();
}
