import { createMiddleware, createStart } from "@tanstack/react-start";
import { securityHeaders } from "@/lib/security-headers";
import { editorOrigin, isSameOrigin } from "@/server/office-reach";

/**
 * Resolve Office origin for the current page, replacing loopback with the server address where
 * appropriate; see office-reach.ts.
 */
function officeOrigin(requestUrl: string): string | null {
  const url = process.env.COLLABORA_URL?.trim();
  // Same-origin editor hosting is already covered by self.
  if (!url || isSameOrigin(url)) return null;
  try {
    return editorOrigin(url, new URL(requestUrl).origin);
  } catch {
    return null;
  }
}

let backgroundStarted = false;

/**
 * Once per process, the background loops (server/background.ts): on the first request of any
 * kind, so an MCP or REST call after a restart starts the graph copy and the content index as a
 * browser session does. It does not hold the request.
 */
function startBackground(): void {
  if (backgroundStarted) return;
  backgroundStarted = true;
  void import("@/server/background")
    .then(({ startBackgroundJobs }) => startBackgroundJobs())
    .catch((error: unknown) => {
      backgroundStarted = false;
      console.error("[grafito] no se pudieron arrancar las tareas de fondo:", error);
    });
}

/**
 * Global request middleware initializes installation secrets and starts the background loops
 * before applying security headers to every response.
 */
const withSecurityHeaders = createMiddleware().server(async ({ next, request }) => {
  const { ensureInstallSecrets } = await import("@/server/install-secrets");
  ensureInstallSecrets();
  startBackground();
  const result = await next();
  const headers = securityHeaders(process.env.NODE_ENV !== "production", officeOrigin(request.url));
  for (const [name, value] of Object.entries(headers)) {
    if (!result.response.headers.has(name)) result.response.headers.set(name, value);
  }
  return result;
});

export const startInstance = createStart(() => ({
  requestMiddleware: [withSecurityHeaders],
}));
