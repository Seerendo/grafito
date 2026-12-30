import { createMiddleware, createStart } from "@tanstack/react-start";
import { isLightHub, LIGHT_REASON, lightFunction, lightPath } from "@/domain/federation/light";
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

let database: "unknown" | "ready" | "newer" = "unknown";

/**
 * Nothing goes on before the database is ready, sign-in and the background loops included: they
 * have connections of their own, and nothing may be written in the data of a newer version
 * (scripts/migration-plan.mjs). False when it is of one: that does not change by waiting.
 */
async function databaseUsable(): Promise<boolean> {
  if (database === "unknown") {
    const { ensureDbReady } = await import("@/lib/db");
    await ensureDbReady().then(
      () => (database = "ready"),
      (error: unknown) => {
        if (!(error instanceof Error && error.name === "NewerData")) throw error;
        database = "newer";
      },
    );
  }
  return database === "ready";
}

/** The reason is in the log: it is not for whoever passes by. */
const STOPPED =
  "Grafito está detenido por su seguridad. Quien lo administra encontrará el motivo en el registro del servidor.\n\n" +
  "Grafito is stopped for its safety. Whoever runs it will find the reason in the log of the server.\n";

let defaultsChecked = false;

/**
 * Once per process: name the public compose passwords a server installation still uses. Only
 * advice, so it neither holds nor fails the request that triggers it.
 */
function warnPublicDefaults(): void {
  if (defaultsChecked) return;
  defaultsChecked = true;
  void import("@/domain/public-defaults")
    .then(({ publicDefaultsInUse }) => {
      const names = publicDefaultsInUse(process.env);
      if (names.length === 0) return;
      console.warn(
        `[grafito] ${process.env.BETTER_AUTH_URL} usa valores públicos de docker-compose.yml: ` +
          `${names.join(", ")}. Defínelos en .env (pasos en docs/OPERATIONS.md).`,
      );
    })
    .catch(() => undefined);
}

let startNoted = false;

/** Once per process: the version in the log, and a clean end when asked to stop. */
function noteStart(): void {
  if (startNoted || process.env.NODE_ENV !== "production") return;
  startNoted = true;
  void import("@/server/shutdown").then(({ exitWhenStopped }) => exitWhenStopped());
  void import("@/server/version").then(({ APP_VERSION }) =>
    console.info(`[grafito] Grafito ${APP_VERSION}`),
  );
}

/**
 * Global request middleware initializes installation secrets, starts the background loops and
 * warns once about public default passwords before applying security headers to every response.
 */
const withSecurityHeaders = createMiddleware().server(async ({ next, request }) => {
  const { ensureInstallSecrets } = await import("@/server/install-secrets");
  ensureInstallSecrets();
  if (!(await databaseUsable()))
    return new Response(STOPPED, {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  if (!backgroundStarted) (await import("@/server/livekit")).ensureCallKeys();
  noteStart();
  startBackground();
  warnPublicDefaults();
  if (isLightHub(process.env) && !lightPath(new URL(request.url).pathname))
    return Response.json({ error: LIGHT_REASON }, { status: 403 });
  const { pathRefusal } = await import("@/server/modules");
  const refusal = await pathRefusal(new URL(request.url).pathname);
  if (refusal) return refusal;
  const result = await next();
  const headers = securityHeaders(process.env.NODE_ENV !== "production", officeOrigin(request.url));
  for (const [name, value] of Object.entries(headers)) {
    if (!result.response.headers.has(name)) result.response.headers.set(name, value);
  }
  return result;
});

/** A light Hub has no documents: whatever asks for them is refused here, and not one by one. */
const withoutDocuments = createMiddleware({ type: "function" }).server(({ next, serverFnMeta }) => {
  if (isLightHub(process.env) && !lightFunction(serverFnMeta.filename, serverFnMeta.name))
    throw new Error(LIGHT_REASON);
  return next();
});

/**
 * What is of a module that is off is answered here and does not run (server/modules.ts). It is an
 * answer and not an error: the screens already know what to do with one that says no.
 */
const withoutWhatIsOff = createMiddleware({ type: "function" }).server(
  async ({ next, serverFnMeta }) => {
    const { functionRefusal } = await import("@/server/modules");
    const refusal = await functionRefusal(serverFnMeta.filename, serverFnMeta.name);
    // Start takes the `result` of a middleware that does not go on; its types do not say it.
    if (refusal) return { result: refusal } as never;
    return next();
  },
);

export const startInstance = createStart(() => ({
  functionMiddleware: [withoutDocuments, withoutWhatIsOff],
  requestMiddleware: [withSecurityHeaders],
}));
