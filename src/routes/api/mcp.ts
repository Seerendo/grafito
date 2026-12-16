import { createFileRoute } from "@tanstack/react-router";
import { PERMISSION } from "@/domain/permissions";
import { resolveToken, TOKEN_PREFIX } from "@/server/api-tokens";
import { apiError, json } from "@/server/api";
import { handleMcp, INSTRUCTIONS } from "@/server/mcp/protocol";
import { mcpLocale } from "@/server/mcp/localize";
import { translate } from "@/domain/i18n";
import { vaultTools } from "@/server/mcp/tools";
import { readUserProfile } from "@/server/profile";
import { APP_VERSION } from "@/server/version";

const MAX_BODY = 1024 * 1024;

function unauthorized(message: string): Response {
  const response = apiError(401, message);
  response.headers.set("www-authenticate", 'Bearer realm="grafito"');
  return response;
}

/**
 * POST /api/mcp: the MCP server (Streamable HTTP, JSON answers). Only a personal gft_ token
 * signs in, so a browser session cannot be used from another site; its role decides the tools.
 */
export const Route = createFileRoute("/api/mcp")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          // Before the person is known, the client's language; then their preference.
          let locale = mcpLocale("", request.headers.get("accept-language"));
          const header = request.headers.get("authorization") ?? "";
          const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
          if (!bearer.startsWith(TOKEN_PREFIX))
            return unauthorized(
              translate(locale, "Usa un token personal (Cuenta → API) como Bearer."),
            );
          const { getSql } = await import("@/lib/db");
          const sql = await getSql();
          const userId = await resolveToken(sql, bearer);
          if (!userId) return unauthorized(translate(locale, "Token no válido."));
          const profile = await readUserProfile(sql, userId);
          locale = mcpLocale(profile.locale, request.headers.get("accept-language"));
          if (!profile.isAdmin && !profile.permissions.includes(PERMISSION.apiUse))
            return apiError(403, translate(locale, "Tu rol no puede usar la API."));
          const raw = await request.text();
          if (raw.length > MAX_BODY)
            return apiError(413, translate(locale, "La petición es demasiado grande."));
          let body: unknown;
          try {
            body = JSON.parse(raw);
          } catch {
            return json(
              { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
              400,
            );
          }
          const tools = vaultTools(sql, userId, profile, locale);
          const answer = await handleMcp(
            {
              version: APP_VERSION,
              tools: tools.tools,
              call: tools.run,
              instructions: translate(locale, INSTRUCTIONS),
            },
            body,
          );
          if (!answer) return new Response(null, { status: 202 });
          return json(answer);
        } catch (error) {
          console.error("[mcp]", error);
          return apiError(500, "Error interno.");
        }
      },
      GET: () => new Response(null, { status: 405, headers: { allow: "POST" } }),
      DELETE: () => new Response(null, { status: 405, headers: { allow: "POST" } }),
    },
  },
});
