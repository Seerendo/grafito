import { createFileRoute } from "@tanstack/react-router";
import { PERMISSION } from "@/domain/permissions";
import { resolveToken, TOKEN_PREFIX } from "@/server/api-tokens";
import { tokenRefusal } from "@/domain/token-scope";
import { apiError, json, noteDenied } from "@/server/api";
import { noteAccess, requestIp } from "@/server/audit";
import { handleMcp, INSTRUCTIONS } from "@/server/mcp/protocol";
import { mcpLocale } from "@/server/mcp/localize";
import { translate } from "@/domain/i18n";
import { activeExtensions, vaultTools } from "@/server/mcp/tools";
import { allows, readUserProfile } from "@/server/profile";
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
          const token = await resolveToken(sql, bearer);
          if (!token) {
            noteDenied(sql, request, "Token no válido.", {}, "MCP");
            return unauthorized(translate(locale, "Token no válido."));
          }
          const { userId } = token;
          const refusal = tokenRefusal(token, "mcp", request.method);
          if (refusal) {
            noteDenied(sql, request, refusal, { actorId: userId }, "MCP");
            return apiError(403, translate(locale, refusal));
          }
          const profile = await readUserProfile(sql, userId);
          locale = mcpLocale(profile.locale, request.headers.get("accept-language"));
          if (!allows(profile, PERMISSION.mcpUse)) {
            noteDenied(
              sql,
              request,
              "Tu rol no puede usar asistentes.",
              { actorId: userId },
              "MCP",
            );
            return apiError(403, translate(locale, "Tu rol no puede usar asistentes."));
          }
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
          const tools = vaultTools(sql, userId, profile, locale, {
            readOnly: token.readOnly,
            extensions: await activeExtensions(sql),
            note: (call) =>
              noteAccess(sql, {
                actorId: userId,
                actorName: profile.loginName || profile.displayName,
                action: "mcp",
                outcome: call.outcome,
                area: "MCP",
                target: call.target,
                detail: `${call.tool} (${token.name})`,
                ip: requestIp(request),
              }),
          });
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
