import { copyText } from "@/lib/clipboard";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { TextAction } from "@/components/ui/TextAction";
import { createApiToken, myApiTokens, revokeApiToken } from "@/server/api-tokens.functions";
import { SURFACE_KEY, TOKEN_DAYS, TOKEN_SURFACES, type TokenSurface } from "@/domain/token-scope";
import { intl, t } from "@/app/i18n";
import { usePermissions } from "@/app/permissions";
import type { PermissionKey } from "@/domain/permissions";

/**
 * Account API settings: the MCP server's address and the personal tokens that sign in to it and to
 * the REST API. Each token is shown only once.
 */

type Token = Extract<Awaited<ReturnType<typeof myApiTokens>>, { ok: true }>["tokens"][number];

const SURFACE: Record<TokenSurface, string> = { rest: "API REST", mcp: "MCP", webdav: "WebDAV" };
const field = "h-10 min-w-0 rounded-md border border-line bg-inset px-3 text-sm";

/** What a token may do, when it is less than everything, and until when. */
function limits(token: Token): string {
  const parts: string[] = [];
  if (token.surfaces.length < TOKEN_SURFACES.length)
    parts.push(token.surfaces.map((surface) => SURFACE[surface]).join(", "));
  if (token.readOnly) parts.push(t("solo lectura"));
  if (token.expiresAt) {
    const date = new Date(token.expiresAt);
    parts.push(
      t(date.getTime() < Date.now() ? "caducó el {0}" : "caduca el {0}", {
        0: date.toLocaleDateString(intl()),
      }),
    );
  }
  return parts.map((part) => ` · ${part}`).join("");
}

export function ApiTokens() {
  const can = usePermissions();
  const offered = TOKEN_SURFACES.filter((item) => can(SURFACE_KEY[item] as PermissionKey));
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [hidden, setHidden] = useState(false);
  const [name, setName] = useState("");
  const [surface, setSurface] = useState<TokenSurface | "">("");
  const [days, setDays] = useState(0);
  const [readOnly, setReadOnly] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [mcpUrl, setMcpUrl] = useState("");
  const [copiedUrl, setCopiedUrl] = useState(false);

  const load = () =>
    myApiTokens()
      .then((result) => {
        if (!result.ok) setHidden(true);
        else setTokens(result.tokens);
      })
      .catch(() => setHidden(true));

  useEffect(() => {
    void load();
    setMcpUrl(`${window.location.origin}/api/mcp`);
  }, []);

  if (hidden) return null;
  return (
    <section>
      {offered.includes("mcp") ? (
        <div data-ui="mcp-url" className="mb-4 flex items-center gap-2 text-sm">
          <span className="shrink-0 text-muted">{t("Servidor MCP")}</span>
          <code className="min-w-0 flex-1 truncate rounded bg-inset px-2 py-1 text-xs">
            {mcpUrl}
          </code>
          <button
            type="button"
            aria-label={t("Copiar dirección")}
            onClick={() => {
              void copyText(mcpUrl).then(() => setCopiedUrl(true));
            }}
            className="shrink-0 text-faint hover:text-fg"
          >
            {copiedUrl ? <Check className="size-4" /> : <Copy className="size-4" />}
          </button>
        </div>
      ) : null}
      {offered.length ? (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void createApiToken({
              data: { name, days, readOnly, surfaces: surface ? [surface] : offered },
            }).then(async (result) => {
              if (!result.ok) return;
              setFresh(result.token);
              setCopied(false);
              setName("");
              await load();
            });
          }}
        >
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label={t("Nombre del token")}
            placeholder={t("Nombre (p. ej. «Script de respaldo»)")}
            className={`${field} flex-1 basis-56`}
          />
          <select
            value={surface}
            onChange={(event) => setSurface(event.target.value as TokenSurface | "")}
            aria-label={t("Uso del token")}
            className={field}
          >
            <option value="">
              {offered.length === TOKEN_SURFACES.length
                ? t("API, MCP y WebDAV")
                : offered.map((item) => SURFACE[item]).join(", ")}
            </option>
            {offered.map((item) => (
              <option key={item} value={item}>
                {SURFACE[item]}
              </option>
            ))}
          </select>
          <select
            value={days}
            onChange={(event) => setDays(Number(event.target.value))}
            aria-label={t("Caducidad")}
            className={field}
          >
            {TOKEN_DAYS.map((item) => (
              <option key={item} value={item}>
                {item ? t("{0} días", { 0: item }) : t("Sin caducidad")}
              </option>
            ))}
          </select>
          <label className="flex h-10 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={readOnly}
              onChange={(event) => setReadOnly(event.target.checked)}
            />
            {t("Solo lectura")}
          </label>
          <button
            type="submit"
            className="h-10 rounded-md border border-line px-4 text-sm hover:bg-elevated"
          >
            {t("Crear token")}
          </button>
        </form>
      ) : null}
      {fresh ? (
        <div className="mt-3 rounded-md border border-accent/50 bg-elevated p-3 text-sm">
          <p className="text-xs text-muted">{t("Cópialo ahora: no se volverá a mostrar.")}</p>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate text-xs">{fresh}</code>
            <button
              type="button"
              aria-label={t("Copiar token")}
              onClick={() => {
                void copyText(fresh).then(() => setCopied(true));
              }}
              className="shrink-0 text-faint hover:text-fg"
            >
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            </button>
          </div>
        </div>
      ) : null}
      {tokens && tokens.length > 0 ? (
        <ul className="mt-4 overflow-hidden rounded-lg border border-line bg-surface">
          {tokens.map((token) => (
            <li
              key={token.id}
              className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-b-0"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate">{token.name}</span>
                <span className="block text-xs text-muted">
                  {token.prefix}
                  {t("… · creado")} {new Date(token.createdAt).toLocaleDateString(intl())}
                  {token.lastUsedAt
                    ? t(" · usado {0}", { 0: new Date(token.lastUsedAt).toLocaleString(intl()) })
                    : t(" · sin usar")}
                  {limits(token)}
                </span>
              </span>
              {confirming === token.id ? (
                <span className="flex items-center gap-3">
                  <span className="text-muted">{t("¿Revocar?")}</span>
                  <TextAction
                    tone="danger"
                    onClick={() => {
                      setConfirming(null);
                      void revokeApiToken({ data: { id: token.id } }).then(load);
                    }}
                  >
                    {t("Sí")}
                  </TextAction>
                  <TextAction onClick={() => setConfirming(null)}>{t("No")}</TextAction>
                </span>
              ) : (
                <TextAction tone="danger" onClick={() => setConfirming(token.id)}>
                  {t("Revocar")}
                </TextAction>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
