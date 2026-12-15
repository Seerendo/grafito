import { createMiddleware } from "@tanstack/react-start";

/**
 * Standard server-function authentication middleware supplies a verified context.userId. Scope
 * SQL queries to that ID. Missing sessions throw UnauthorizedError from verify.server.ts.
 */
export const authMiddleware = createMiddleware({ type: "function" })
  .client(async ({ next }) => {
    // In a header, never in sendContext: a GET call carries its context in the address, and
    // addresses end up in proxy logs.
    const { bearerHeader } = await import("./bearer");
    return next({ headers: bearerHeader() });
  })
  .server(async ({ next }) => {
    // Import server APIs only through .server modules here; this middleware is also bundled for browsers.
    const { assertSameSiteRequest } = await import("./isolation.server");
    const { requireUserId } = await import("./verify.server");
    assertSameSiteRequest();
    const userId = await requireUserId();
    return next({ context: { userId } });
  });
