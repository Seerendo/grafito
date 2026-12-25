/**
 * The policies of a Hub on the bench (bench.mjs): A decides about each rule, B lets them apply by
 * themselves and C does not delegate them. What is weaker does nothing, what is stricter holds,
 * and what each one had comes back. Not part of `npm test`.
 *
 *   docker compose -f tests/federation/compose.yml build hub-app a-backup
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs E2E_BROWSERS=chrome \
 *   node --test tests/federation/policies.e2e.mjs
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test as run } from "node:test";
import { ids, joined, pages, query, saveDelegation, until } from "./bench.mjs";

/** Each test goes on from the one before: after a failure the rest say nothing. */
let broken = false;
const test = (name, body) =>
  run(name, async (context) => {
    if (broken) return context.skip("one before failed");
    broken = true;
    await body(context);
    broken = false;
  });

const shot = async (site, name, part) => {
  if (!process.env.FEDERATION_SHOTS) return;
  await part?.scrollIntoViewIfNeeded();
  await pages[site].screenshot({ path: join(process.env.FEDERATION_SHOTS, `${name}.png`) });
};
const onHub = () => pages.hub.locator('[data-policy="Norma común"]');
const given = (label) => onHub().locator(`[data-policy-node="${label}"]`);
const rule = (site, name) =>
  pages[site].locator(`[data-ui="received-policies"] [data-rule="${name}"]`);
const setting = async (site, key) =>
  (await query(site, `select value from app_setting where key = $1`, [key]))[0]?.value;
/** What each node had set by itself before the policy. */
const had = {};
const settings = (site) =>
  query(
    site,
    `select key, value from app_setting
     where key in ('session_ttl_seconds', 'audit_retention_days', 'classification_policy')
       or key like 'clamav_%' order by key`,
  );
const floor = async (site) => JSON.parse((await setting(site, "policy_floor")) ?? "{}");
const floorIs = (site, wanted) =>
  until(async () => {
    try {
      assert.deepEqual(await floor(site), wanted);
      return true;
    } catch {
      return false;
    }
  }, `the floor of ${site}`);
/** The state of a rule as the Hub shows it. */
const told = (label, name, state) =>
  given(label).locator(`[data-rule="${name}"][data-state="${state}"]`).waitFor({ timeout: 40_000 });

test("A and B delegate policies, one with its approval; C does not", async () => {
  for (const site of ["a", "b", "c"]) {
    await joined(site, `Sede ${site.toUpperCase()}`);
    const page = pages[site];
    const name = site === "c" ? "federation.storage.read" : "federation.policies.manage";
    await page.locator(`[name="${name}"]`).check();
    if (site === "b")
      await page
        .locator("li", { has: page.locator(`[name="${name}"]`) })
        .getByLabel("Pedir mi aprobación")
        .uncheck();
    await saveDelegation(page);
    await until(
      async () =>
        (await query("hub", `select delegation from federation_node where id = $1`, [ids[site]]))[0]
          .delegation.length === 1,
      `the delegation of ${site} on the Hub`,
    );
  }
});

test("a policy is written, published and assigned to those that take it", async () => {
  // B already keeps the audit for longer than the policy will ask.
  await query(
    "b",
    `insert into app_setting (key, value) values ('audit_retention_days', '900')
     on conflict (key) do update set value = excluded.value`,
  );
  for (const site of ["a", "b"]) had[site] = await settings(site);
  const page = pages.hub;
  await page.getByRole("button", { name: "Nueva política" }).click();
  const form = page.locator('[data-ui="policy-form"]');
  await form.locator('[name="policy-name"]').fill("Norma común");
  for (const name of [
    "session.max",
    "audit.keep",
    "classes.forbid",
    "password.min",
    "files.encrypted",
  ])
    await form.locator(`[name="rule:${name}"]`).check();
  await form.locator('[name="value:session.max"]').selectOption({ label: "1 h" });
  await form.locator('[name="value:audit.keep"]').fill("700");
  await form.locator('[name="value:password.min"]').fill("12");
  await form.locator('[name="cell:internal.download"]').check();
  await shot("hub", "policy-form", form);
  await form.getByRole("button", { name: "Publicar" }).click();
  await form.waitFor({ state: "detached" });
  await onHub().getByRole("button", { name: "Detalles" }).click();
  await given("Sede C").getByText("No delega políticas").waitFor();
  assert.equal(await given("Sede C").getByRole("checkbox").isDisabled(), true);
  for (const label of ["Sede A", "Sede B"]) {
    await given(label).getByRole("checkbox").click();
    await until(() => given(label).getByRole("checkbox").isChecked(), `assigned to ${label}`);
  }
});

test("B applies only what is stricter, and says what it cannot do", async () => {
  await told("Sede B", "session.max", "compliant");
  await told("Sede B", "audit.keep", "compliant");
  await told("Sede B", "files.encrypted", "non_compliant");
  await told("Sede B", "password.min", "not_supported");
  assert.deepEqual(await floor("b"), {
    session: 3600,
    audit: 700,
    forbid: ["internal.download"],
  });
  // The settings of B are as they were, and its audit counts more than the policy.
  assert.deepEqual(await settings("b"), had.b);
  const text = await given("Sede B").locator('[data-rule="audit.keep"]').textContent();
  assert.match(text, /900/);
  const [lease] = await query(
    "b",
    `select max(expires_at) < now() + interval '61 minutes' as soon from app_lease`,
  );
  assert.equal(lease.soon, true);
});

test("A decides rule by rule, and the Hub sees what it decided", async () => {
  await told("Sede A", "session.max", "pending");
  assert.deepEqual(await floor("a"), {});
  await rule("a", "session.max").getByRole("button", { name: "Aceptar" }).waitFor();
  await shot("a", "policies-node", pages.a.locator('[data-ui="received-policies"]'));
  await rule("a", "session.max").getByRole("button", { name: "Aceptar" }).click();
  await rule("a", "audit.keep").getByRole("button", { name: "Rechazar" }).click();
  await rule("a", "classes.forbid").getByRole("button", { name: "Aceptar" }).click();
  await floorIs("a", { session: 3600, forbid: ["internal.download"] });
  await told("Sede A", "session.max", "compliant");
  await told("Sede A", "audit.keep", "non_compliant");
  await given("Sede A").getByText("rechazada allí").waitFor();
  // What is only checked has nothing to accept.
  assert.equal(await rule("a", "password.min").getByRole("button", { name: "Aceptar" }).count(), 0);
});

test("an exception is asked for on B, given on the Hub and taken back", async () => {
  await rule("b", "session.max").getByRole("button", { name: "Pedir una excepción" }).click();
  await rule("b", "session.max").locator('[name="exception-reason"]').fill("Turno de noche");
  await rule("b", "session.max").getByRole("button", { name: "Pedir", exact: true }).click();
  const asked = given("Sede B").locator('[data-exception="asked"]');
  await asked.getByText("Turno de noche").waitFor({ timeout: 40_000 });
  await shot("hub", "policies-hub", onHub());
  await asked.getByRole("button", { name: "Aprobar 30 días" }).click();
  await told("Sede B", "session.max", "excepted");
  assert.equal((await floor("b")).session, undefined);
  await given("Sede B").getByRole("button", { name: "Retirar la excepción" }).click();
  await told("Sede B", "session.max", "compliant");
  assert.equal((await floor("b")).session, 3600);
});

test("a stricter version applies on B and waits on A, where the one before goes on", async () => {
  await onHub().getByRole("button", { name: "Cambiar" }).click();
  const form = pages.hub.locator('[data-ui="policy-form"]');
  await form.locator('[name="value:session.max"]').selectOption({ label: "15 min" });
  await form.getByRole("button", { name: "Publicar" }).click();
  await form.waitFor({ state: "detached" });
  await onHub().getByText("Versión 2").first().waitFor();
  await until(async () => (await floor("b")).session === 900, "version 2 on B");
  await told("Sede A", "session.max", "pending");
  assert.equal((await floor("a")).session, 3600);
});

test("both screens fit a phone", async () => {
  for (const site of ["hub", "a"]) {
    await pages[site].setViewportSize({ width: 390, height: 844 });
    const wide = await pages[site].evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert.equal(wide, 0, site);
    await shot(
      site,
      `policies-${site}-390`,
      pages[site].locator(
        site === "hub" ? '[data-ui="policies"]' : '[data-ui="received-policies"]',
      ),
    );
    await pages[site].setViewportSize({ width: 1280, height: 900 });
  }
});

test("without the policy, each one has what it had", async () => {
  await onHub().getByRole("button", { name: "Eliminar" }).click();
  await pages.hub.getByRole("dialog").getByRole("button", { name: "Eliminar" }).click();
  await onHub().waitFor({ state: "detached" });
  await floorIs("a", {});
  await floorIs("b", {});
  for (const site of ["a", "b"]) {
    assert.deepEqual(await settings(site), had[site]);
    await pages[site].locator('[data-ui="received-policies"]').waitFor({ state: "detached" });
  }
  assert.equal((await query("hub", `select 1 from federation_policy_assignment`)).length, 0);
});
