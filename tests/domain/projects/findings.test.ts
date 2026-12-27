import assert from "node:assert/strict";
import { test } from "node:test";
import {
  atLeast,
  imageName,
  readAlert,
  readReport,
  severityOf,
} from "../../../src/domain/projects/findings.ts";

const match = (more: Record<string, any> = {}) => ({
  vulnerability: {
    id: "GHSA-aaaa",
    severity: "High",
    dataSource: "https://github.com/advisories/GHSA-aaaa",
    fix: { versions: ["1.2.4"], state: "fixed" },
    description: "Se puede romper.",
    ...more.vulnerability,
  },
  relatedVulnerabilities: [{ id: "CVE-2026-1" }],
  artifact: {
    name: "libpar",
    version: "1.2.3",
    type: "npm",
    locations: [{ path: "/app/package-lock.json" }],
    ...more.artifact,
  },
});
const grype = (matches: object[], userInput = "registry.casa/app:1.0") => ({
  matches,
  source: { type: "image", target: { userInput } },
  descriptor: { name: "grype", version: "0.122.1" },
});

test("Grype: the same finding keeps its key with another version, tag or digest", () => {
  const one = readReport(grype([match()]))!;
  const two = readReport(
    grype(
      [match({ artifact: { version: "1.2.9" } })],
      `registry.casa/app@sha256:${"a".repeat(64)}`,
    ),
  )!;
  assert.equal(one.target, "registry.casa/app");
  assert.equal(one.whole, true);
  assert.equal(one.findings[0]!.key, two.findings[0]!.key);
  assert.equal(one.findings[0]!.title, "CVE-2026-1 · libpar");
  assert.deepEqual(one.findings[0]!.detail, {
    id: "CVE-2026-1",
    text: "Se puede romper.",
    component: "libpar",
    version: "1.2.3",
    fixed: "1.2.4",
    places: ["/app/package-lock.json"],
  });
  const other = readReport(grype([match({ artifact: { name: "otra" } })]))!;
  assert.notEqual(one.findings[0]!.key, other.findings[0]!.key);
});

test("the same one in two places is one, as grave as the gravest", () => {
  const { findings } = readReport(
    grype([
      match(),
      match({
        vulnerability: { severity: "Critical" },
        artifact: { locations: [{ path: "/otra/package-lock.json" }] },
      }),
    ]),
  )!;
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.severity, "critical");
  assert.deepEqual(findings[0]!.detail.places, [
    "/app/package-lock.json",
    "/otra/package-lock.json",
  ]);
});

test("the name of an image, without what changes", () => {
  assert.equal(imageName("docker:casa:5000/app:1.0"), "casa:5000/app");
  assert.equal(imageName("casa:5000/app"), "casa:5000/app");
  assert.equal(imageName(`app@sha256:${"0".repeat(64)}`), "app");
});

test("Trivy: packages, settings and secrets, and never what a secret says", () => {
  const read = readReport({
    SchemaVersion: 2,
    ArtifactName: "app:2",
    ArtifactType: "container_image",
    Results: [
      {
        Target: "app (alpine)",
        Type: "alpine",
        Vulnerabilities: [
          { VulnerabilityID: "CVE-1", PkgName: "ssl", InstalledVersion: "1", Severity: "LOW" },
        ],
      },
      {
        Target: "Dockerfile",
        Misconfigurations: [
          { ID: "DS002", Title: "root", Status: "FAIL", Severity: "HIGH" },
          { ID: "DS003", Title: "bien", Status: "PASS", Severity: "HIGH" },
        ],
        Secrets: [{ RuleID: "aws", Title: "AWS", Severity: "CRITICAL", Match: "clave=MUYSECRETA" }],
      },
    ],
  })!;
  assert.equal(read.target, "app");
  assert.deepEqual(
    read.findings.map((one) => [one.detail.id, one.severity]),
    [
      ["CVE-1", "low"],
      ["DS002", "high"],
      ["aws", "critical"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(read), /MUYSECRETA/);
});

test("SARIF: the severity of the rule, without what was dismissed and without counting lines", () => {
  const sarif = (line: number) => ({
    version: "2.1.0",
    runs: [
      {
        automationDetails: { id: "image/postgres/" },
        tool: {
          driver: {
            name: "Grype",
            rules: [
              {
                id: "CVE-1-busybox",
                shortDescription: { text: "CVE-1 medium vulnerability for busybox package" },
                helpUri: "https://ejemplo.org/CVE-1",
                properties: { "security-severity": "6.5" },
              },
            ],
          },
        },
        results: [
          {
            ruleId: "CVE-1-busybox",
            level: "error",
            message: { text: "A medium vulnerability" },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: "lib/apk/db" },
                  region: { startLine: line },
                },
              },
            ],
          },
          { ruleId: "otra", message: { text: "x" }, suppressions: [{ kind: "external" }] },
        ],
      },
    ],
  });
  const read = readReport(sarif(4))!;
  assert.equal(read.target, "image/postgres");
  assert.equal(read.findings.length, 1);
  assert.equal(read.findings[0]!.severity, "medium");
  assert.deepEqual(read.findings[0]!.detail.places, ["lib/apk/db:4"]);
  assert.equal(readReport(sarif(90))!.findings[0]!.key, read.findings[0]!.key);
});

test("Alertmanager says when it is over, and is not everything there is", () => {
  const read = readReport({
    groupKey: "{}",
    alerts: [
      {
        status: "resolved",
        fingerprint: "ab12",
        labels: { alertname: "DiscoLleno", severity: "critical", instance: "db:9100" },
        annotations: { summary: "Queda poco disco" },
        startsAt: "2026-01-01T00:00:00Z",
        endsAt: "2026-01-02T00:00:00Z",
        generatorURL: "javascript:alert(1)",
      },
    ],
  })!;
  assert.equal(read.whole, false);
  assert.deepEqual(
    { ...read.findings[0], detail: null },
    {
      key: "alert|ab12",
      title: "Queda poco disco",
      severity: "critical",
      url: "",
      detail: null,
      gone: "resolved",
      at: Date.UTC(2026, 0, 2),
    },
  );
});

test("the alerts of GitHub: open, and over with its reason", () => {
  const alert = (state: string) => ({
    repository: { id: 7, full_name: "casa/taller" },
    alert: {
      number: 3,
      state,
      html_url: "https://github.com/casa/taller/security/dependabot/3",
      updated_at: "2026-01-01T00:00:00Z",
      dependency: { package: { ecosystem: "npm", name: "lib" }, manifest_path: "package.json" },
      security_advisory: { cve_id: "CVE-9", summary: "Mal", severity: "high" },
      security_vulnerability: {
        severity: "critical",
        vulnerable_version_range: "< 2",
        first_patched_version: { identifier: "2.0.0" },
      },
    },
  });
  const open = readAlert("dependabot_alert", alert("open"))!.findings[0]!;
  assert.equal(open.title, "CVE-9 · lib");
  assert.equal(open.severity, "critical");
  assert.equal("gone" in open, false);
  const fixed = readAlert("dependabot_alert", alert("fixed"))!.findings[0]!;
  assert.equal(fixed.gone, "fixed");
  assert.equal(fixed.key, open.key);
  assert.equal(readAlert("push", alert("open")), null);
});

test("what is not known is not taken, and what is odd breaks nothing", () => {
  for (const one of [null, 1, "x", [], {}, { matches: [] }, { runs: 3 }, { alerts: [] }])
    assert.equal(readReport(one), null);
  assert.deepEqual(readReport(grype([{}, null as never]))!.findings, []);
  assert.deepEqual(readReport({ version: "2.1.0", runs: [null] })!.findings, []);
  const cut = readReport(
    grype([match({ vulnerability: { description: `${"a".repeat(1999)}😀` } })]),
  )!;
  assert.doesNotMatch(cut.findings[0]!.detail.text!, /\p{Surrogate}/u);
});

test("severities, and from which one", () => {
  assert.equal(severityOf("Negligible"), "low");
  assert.equal(severityOf("???"), "medium");
  assert.equal(atLeast("critical", "high"), true);
  assert.equal(atLeast("medium", "high"), false);
  assert.equal(atLeast("critical", "none"), false);
});
