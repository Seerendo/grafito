import { cpSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
import { isMigrationFile } from "./scripts/migration-plan.mjs";
import { completeSpanish, isExcalidrawSpanish } from "./src/domain/i18n/excalidraw-es.ts";

/** The files `src/lib/db.ts` globs — same directory, same non-recursive scope. */
function hasGlobbedMigrations(root: string): boolean {
  try {
    return readdirSync(join(root, "migrations")).some(isMigrationFile);
  } catch {
    return false;
  }
}

/**
 * Finish PGLite bootstrap during dev-server setup (before traffic). Vite awaits
 * async `configureServer` hooks. Production: `src/lib/db` kicks `ensureDbReady`
 * on import.
 */
function pgliteBootstrapPlugin(): Plugin {
  return {
    name: "grafito:pglite-bootstrap",
    apply: "serve",
    async configureServer(server) {
      if (!hasGlobbedMigrations(server.config.root)) return;
      try {
        const mod = (await server.ssrLoadModule("/src/lib/db.ts")) as {
          ensureDbReady?: () => Promise<void>;
        };
        if (typeof mod.ensureDbReady === "function") {
          await mod.ensureDbReady();
        }
      } catch (err) {
        console.error("[grafito] DB bootstrap failed:", err);
        throw err;
      }
    },
  };
}

/**
 * Serve Excalidraw fonts locally for offline drawings. Copy them to ignored public/excalidraw
 * during startup/build; see DrawingView.tsx.
 */
function excalidrawAssetsPlugin(): Plugin {
  return {
    name: "grafito:excalidraw-assets",
    buildStart() {
      const from = join(process.cwd(), "node_modules/@excalidraw/excalidraw/dist/prod/fonts");
      const to = join(process.cwd(), "public/excalidraw/fonts");
      if (existsSync(from) && !existsSync(to)) cpSync(from, to, { recursive: true });
    },
  };
}

/** Excalidraw's Spanish lacks what its latest versions added: Grafito's words complete it. */
function excalidrawSpanishPlugin(): Plugin {
  return {
    name: "grafito:excalidraw-spanish",
    transform(code, id) {
      return isExcalidrawSpanish(id) ? { code: completeSpanish(code), map: null } : null;
    },
  };
}

// Production Nitro preset: node-server emits .output/server/index.mjs for Docker; NITRO_PRESET=vercel targets Vercel.
const nitroPreset = process.env.NITRO_PRESET?.trim() || "node-server";

// Tells a page open since before an update from one of this build (src/lib/build.ts). Kept in the
// environment so that the pages and the server get the same one.
const build = (process.env.GRAFITO_BUILD ||= `build-${Date.now().toString(36)}`);

// Development listens on 0.0.0.0:8080 for access outside the container or host.
export default defineConfig(({ command, isPreview }) => ({
  server: {
    host: "0.0.0.0",
    port: 8080,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
  },
  resolve: { tsconfigPaths: true },
  define: { __GRAFITO_BUILD__: JSON.stringify(build) },
  plugins: [
    pgliteBootstrapPlugin(),
    excalidrawAssetsPlugin(),
    excalidrawSpanishPlugin(),
    tailwindcss(),
    tanstackStart(),
    ...(command === "build" || isPreview
      ? [
          nitro({
            preset: nitroPreset,
            plugins: ["./src/boot.ts"],
            // PGLite reads pglite.data and pglite.wasm next to its own module at runtime.
            // Bundled into _libs/ those files are left behind, so without DATABASE_URL
            // the server failed with ENOENT. Traced, the whole package lands in
            // .output/server/node_modules with them.
            traceDeps: ["@electric-sql/pglite*"],
          }),
        ]
      : []),
    viteReact(),
  ],
}));
