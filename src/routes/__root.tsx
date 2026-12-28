import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { useEffect, useSyncExternalStore } from "react";
import { installBlankClickGuard } from "@/app/blank-click";
import { installInputModality } from "@/app/input-modality";
import { installSelectEscape } from "@/app/select-escape";
import { applyLocale, getLocale, LOCALE_COOKIE, localeFromCookie, useLocale } from "@/app/i18n";
import { themeBootScript } from "@/app/theme";
import { SessionSync } from "@/components/session/SessionSync";
import { SessionWatch } from "@/components/session/SessionWatch";
import { UploadQueuePanel } from "@/components/vault/UploadQueuePanel";
import { DEFAULT_DESIGN, isDesign, type Design } from "@/domain/design";
import type { Locale } from "@/domain/i18n";
import appCss from "../styles.css?url";

const APP_NAME = "Grafito";
const APP_DESCRIPTION = "Bóveda de notas en Markdown con enlaces, menciones y grafo.";
const THEME_BOOT = themeBootScript();

/**
 * Request language from the locale cookie, read through headers on the server or
 * document.cookie in the browser; default Spanish.
 */
const requestLocale = createIsomorphicFn()
  .server(async (): Promise<Locale> => {
    const { getCookie } = await import("@tanstack/react-start/server");
    return localeFromCookie(`${LOCALE_COOKIE}=${getCookie(LOCALE_COOKIE) ?? ""}`) ?? "es";
  })
  .client(async (): Promise<Locale> => localeFromCookie(document.cookie) ?? getLocale());

/**
 * Installation design from server/design.ts. SSR renders html data-design from the database;
 * the browser preserves that value.
 */
const requestDesign = createIsomorphicFn()
  .server(async (): Promise<Design> => {
    const { getSql } = await import("@/lib/db");
    const { readDesign } = await import("@/server/design");
    return readDesign(await getSql());
  })
  .client(async (): Promise<Design> => {
    const value = document.documentElement.dataset.design;
    return isDesign(value) ? value : DEFAULT_DESIGN;
  });

/** A light Hub, by the environment of the server; the browser reads it from the page. */
const requestLight = createIsomorphicFn()
  .server(async (): Promise<boolean> => {
    const { isLightHub } = await import("@/domain/federation/light");
    return isLightHub(process.env);
  })
  .client(async (): Promise<boolean> => document.documentElement.dataset.hub === "light");

export const Route = createRootRoute({
  beforeLoad: async () => ({
    locale: await requestLocale(),
    design: await requestDesign(),
    light: await requestLight(),
  }),
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: APP_NAME },
      { name: "description", content: APP_DESCRIPTION },
      { name: "theme-color", content: "#12110e" },
      { property: "og:title", content: APP_NAME },
      { property: "og:description", content: APP_DESCRIPTION },
      { property: "og:image", content: "/og.jpg" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/icon-180.png" },
    ],
  }),
  component: RootDocument,
});

const noop = () => () => undefined;

function RootDocument() {
  const { locale: initial, design, light } = Route.useRouteContext();
  // Set request language before rendering so SSR and hydration produce identical text.
  const hydrated = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
  if (!hydrated) applyLocale(initial);
  const locale = useLocale();
  // Prevent stray carets on blank-space and label clicks; see app/blank-click.ts.
  useEffect(() => installBlankClickGuard(), []);
  useEffect(() => installInputModality(), []);
  useEffect(() => installSelectEscape(), []);

  return (
    <html
      lang={locale}
      data-design={design}
      data-hub={light ? "light" : undefined}
      suppressHydrationWarning
    >
      <head>
        <HeadContent />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body>
        <SessionSync />
        <SessionWatch />
        {/* Changing language remounts the app with translated text. */}
        <Outlet key={locale} />
        {light ? null : <UploadQueuePanel />}
        <Scripts />
      </body>
    </html>
  );
}
