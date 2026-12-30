/**
 * A page left open while Grafito is updated is told so, and is loaded again only when they say.
 *
 * Against the test stack: node --test tests/e2e/new-version.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, signIn } from "./vault-harness.mjs";

describe("a new version", { timeout: 180_000 }, () => {
  let browser;
  let page;
  /** What the server says it is, when it is not what it is. */
  let says = null;

  before(async () => {
    browser = await playwright.chromium.launch({
      ...(engines.includes("chrome") ? { channel: "chrome" } : {}),
    });
    page = (await signIn(browser, await member("e2eversion"))).page;
    await page.route(/_serverFn/, async (route) => {
      if (!says || route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const body = await response.text();
      await route.fulfill({ response, body: body.replace(/build-[0-9a-z]+/g, says) });
    });
  });
  after(() => browser?.close());

  const notice = () => page.locator('[data-ui="new-version"]');
  const pulse = () =>
    page.waitForResponse(
      async (response) =>
        /_serverFn/.test(response.url()) && /build-/.test(await response.text().catch(() => "")),
    );

  test("the same one says nothing; another one, once each", async () => {
    await page.goto(`${base}/`);
    await page.locator('[data-ui="taskbar"]').waitFor();
    await pulse();
    assert.equal(await notice().count(), 0);

    says = "build-otra";
    await notice().getByText("Hay una versión nueva de Grafito.").waitFor();
    await notice().getByRole("button", { name: "Cerrar el aviso" }).click();
    await pulse();
    await page.waitForTimeout(500);
    assert.equal(await notice().count(), 0, "closed for that one");

    says = "build-otramas";
    await notice().waitFor();
  });

  test("Recargar brings the new one", async () => {
    says = null;
    const loaded = page.waitForEvent("load");
    await notice().getByRole("button", { name: "Recargar", exact: true }).click();
    await loaded;
    await page.locator('[data-ui="taskbar"]').waitFor();
    await pulse();
    assert.equal(await notice().count(), 0);
  });
});
