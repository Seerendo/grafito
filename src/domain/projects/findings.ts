/**
 * Reports of security and monitoring tools, read into one shape. Pure. The key of a finding is what
 * stays the same from one scan to the next: never the version, the digest or the line.
 */

export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const LEAST = [...SEVERITIES, "none"] as const;
export type Least = (typeof LEAST)[number];

export type FindingDetail = {
  /** How it is called: a CVE, a rule. */
  id: string;
  /** What it says, in the words of the tool. */
  text?: string;
  component?: string;
  version?: string;
  fixed?: string;
  places?: string[];
};
export type Finding = {
  key: string;
  title: string;
  severity: Severity;
  url: string;
  detail: FindingDetail;
  /** The other side says that it is over, and why. */
  gone?: string;
  /** When it says so; null, when it came. */
  at?: number | null;
};
export type Report = {
  tool: string;
  target: string;
  /** Everything there is in that target: what is missing is no longer seen. */
  whole: boolean;
  findings: Finding[];
};

/** Findings of one report that are read. */
export const MOST_FINDINGS = 5000;

type Bag = Record<string, unknown>;
const bag = (value: unknown): Bag =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Bag) : {};
const list = (value: unknown): Bag[] => (Array.isArray(value) ? value.map(bag) : []);
const text = (value: unknown, most = 300): string =>
  (typeof value === "string" ? value : typeof value === "number" ? String(value) : "")
    .replaceAll("\u0000", "")
    .slice(0, most)
    // Half a character, which the database would not take.
    .replace(/\p{Surrogate}/gu, "");
const line = (value: unknown, most = 300) => text(value).split("\n", 1)[0]!.trim().slice(0, most);
const web = (value: unknown): string => {
  const url = text(value, 1001);
  return /^https?:\/\//i.test(url) && url.length <= 1000 ? url : "";
};
const when = (value: unknown): number | null => {
  const at = Date.parse(text(value));
  return Number.isFinite(at) ? at : null;
};

const LEVEL: Record<string, Severity> = {
  critical: "critical",
  high: "high",
  error: "high",
  major: "high",
  page: "high",
  medium: "medium",
  moderate: "medium",
  warning: "medium",
  minor: "low",
  low: "low",
  note: "low",
  info: "low",
  none: "low",
  negligible: "low",
};
/** What a tool cannot tell is not taken as slight. */
export const severityOf = (said: unknown): Severity => LEVEL[text(said).toLowerCase()] ?? "medium";
const scoreOf = (said: unknown): Severity | null => {
  const score = Number(text(said) || NaN);
  if (!(score > 0)) return null;
  return score >= 9 ? "critical" : score >= 7 ? "high" : score >= 4 ? "medium" : "low";
};
export const atLeast = (severity: Severity, least: Least): boolean =>
  least !== "none" && SEVERITIES.indexOf(severity) <= SEVERITIES.indexOf(least);

const keyOf = (...parts: string[]) => parts.map((part) => part.toLowerCase()).join("|");

/** The name of an image without its registry's scheme, its tag and its digest. */
export function imageName(raw: string): string {
  const bare = raw.replace(/^(docker|podman|registry|containerd|oci-dir|dir|file|sbom):/, "");
  return bare.replace(/@sha256:[0-9a-f]+$/, "").replace(/:[\w.-]+$/, "") || raw;
}

/**
 * What came, if it is of one of those that are known; null, if not. `target` is how whoever sends it
 * calls what was looked at, for the tools that do not say it or say it badly.
 */
export function readReport(raw: unknown, target = ""): Report | null {
  const body = bag(raw);
  const report =
    Array.isArray(body.matches) && text(bag(body.descriptor).name) === "grype"
      ? grype(body, target)
      : "SchemaVersion" in body && ("Results" in body || "ArtifactName" in body)
        ? trivy(body, target)
        : Array.isArray(body.runs) && text(body.version).startsWith("2.")
          ? sarif(body, target)
          : Array.isArray(body.alerts) && "groupKey" in body
            ? alerts(body, target)
            : null;
  if (!report) return null;
  // The same one in several places is one, as grave as the gravest of them.
  const once = new Map<string, Finding>();
  for (const one of report.findings.slice(0, MOST_FINDINGS)) {
    one.title = line(one.title) || one.detail.id;
    const was = once.get(one.key);
    if (!was) {
      once.set(one.key, one);
      continue;
    }
    if (SEVERITIES.indexOf(one.severity) < SEVERITIES.indexOf(was.severity))
      was.severity = one.severity;
    was.detail.places = [
      ...new Set([...(was.detail.places ?? []), ...(one.detail.places ?? [])]),
    ].slice(0, 20);
  }
  return { ...report, target: report.target.slice(0, 200), findings: [...once.values()] };
}

const nameOf = (id: string, what: string) => [id, what].filter(Boolean).join(" · ").slice(0, 300);

function grype(body: Bag, named: string): Report {
  const source = bag(body.source);
  const at = bag(source.target);
  const target =
    named || imageName(text(at.userInput) || text(source.target)) || text(source.type) || "grype";
  return {
    tool: "Grype",
    target,
    whole: true,
    findings: list(body.matches).flatMap((match) => {
      const found = bag(match.vulnerability);
      const part = bag(match.artifact);
      const own = text(found.id);
      // The same one comes as GHSA or as CVE depending on where it was looked for.
      const id = own.startsWith("CVE-")
        ? own
        : (list(match.relatedVulnerabilities)
            .map((one) => text(one.id))
            .find((one) => one.startsWith("CVE-")) ?? own);
      const component = text(part.name);
      if (!id || !component) return [];
      return [
        {
          key: keyOf("grype", target, id, text(part.type), component),
          title: nameOf(id, component),
          severity: severityOf(found.severity),
          url: web(found.dataSource),
          detail: {
            id,
            text: text(found.description, 2000),
            component,
            version: text(part.version),
            fixed: (Array.isArray(bag(found.fix).versions)
              ? (bag(found.fix).versions as unknown[])
              : []
            )
              .map((one) => text(one))
              .join(", ")
              .slice(0, 300),
            places: list(part.locations)
              .map((one) => text(one.path))
              .filter(Boolean)
              .slice(0, 20),
          },
        },
      ];
    }),
  };
}

function trivy(body: Bag, named: string): Report {
  const raw = text(body.ArtifactName);
  const target =
    named || (text(body.ArtifactType) === "container_image" ? imageName(raw) : raw) || "trivy";
  const findings: Finding[] = [];
  for (const result of list(body.Results)) {
    const place = text(result.Target);
    for (const one of list(result.Vulnerabilities)) {
      const id = text(one.VulnerabilityID);
      const component = text(one.PkgName);
      if (!id || !component) continue;
      findings.push({
        key: keyOf("trivy", target, id, text(result.Type), component),
        title: nameOf(id, component),
        severity: severityOf(one.Severity),
        url: web(one.PrimaryURL),
        detail: {
          id,
          text: text(one.Title) || text(one.Description, 2000),
          component,
          version: text(one.InstalledVersion),
          fixed: text(one.FixedVersion),
          places: [place].filter(Boolean),
        },
      });
    }
    for (const one of list(result.Misconfigurations)) {
      const id = text(one.ID);
      if (!id || text(one.Status) === "PASS") continue;
      findings.push({
        key: keyOf("trivy", target, id, place),
        title: nameOf(id, line(one.Title)),
        severity: severityOf(one.Severity),
        url: web(one.PrimaryURL),
        detail: {
          id,
          text: text(one.Message, 2000) || text(one.Description, 2000),
          places: [place],
        },
      });
    }
    // What was found is a secret: only where, and never what it says.
    for (const one of list(result.Secrets)) {
      const id = text(one.RuleID);
      if (!id) continue;
      findings.push({
        key: keyOf("trivy", target, id, place),
        title: nameOf(id, line(one.Title)),
        severity: severityOf(one.Severity),
        url: "",
        detail: { id, places: [place] },
      });
    }
  }
  return { tool: "Trivy", target, whole: true, findings };
}

/** The common format of the analyzers (CodeQL, Semgrep, ESLint…). By rule and file: lines move. */
function sarif(body: Bag, named: string): Report {
  const runs = list(body.runs);
  const first = runs[0] ?? {};
  const tool = line(bag(bag(first.tool).driver).name, 80) || "SARIF";
  const target =
    named || text(bag(first.automationDetails).id).replace(/\/+$/, "") || tool.toLowerCase();
  const findings: Finding[] = [];
  for (const run of runs) {
    const { driver, extensions } = bag(run.tool);
    const rules = [bag(driver), ...list(extensions)].flatMap((one) => list(one.rules));
    const known = new Map(rules.map((rule) => [text(rule.id), rule]));
    for (const result of list(run.results)) {
      const index = bag(result.rule).index ?? result.ruleIndex;
      const id =
        text(result.ruleId) ||
        text(bag(result.rule).id) ||
        text(list(bag(driver).rules)[Number(index ?? -1)]?.id);
      if (!id || list(result.suppressions).length || text(result.kind) === "pass") continue;
      if (text(result.baselineState) === "absent") continue;
      const rule = known.get(id) ?? {};
      const places = list(result.locations)
        .map((one) => bag(bag(one.physicalLocation)))
        .map((one) => ({
          uri: text(bag(one.artifactLocation).uri),
          line: Number(bag(one.region).startLine ?? 0),
        }))
        .filter((one) => one.uri);
      const level = text(result.level) || text(bag(rule.defaultConfiguration).level) || "warning";
      findings.push({
        key: keyOf(tool, target, id, places[0]?.uri ?? ""),
        title: line(bag(rule.shortDescription).text) || nameOf(id, line(bag(result.message).text)),
        severity: scoreOf(bag(rule.properties)["security-severity"]) ?? severityOf(level),
        url: web(rule.helpUri),
        detail: {
          id,
          text: text(bag(result.message).text, 2000),
          places: places
            .map((one) => (one.line > 1 ? `${one.uri}:${one.line}` : one.uri))
            .slice(0, 20),
        },
      });
    }
  }
  return { tool, target, whole: true, findings };
}

/** What Alertmanager sends, and Grafana in the same shape. It says when each one is over. */
function alerts(body: Bag, named: string): Report {
  return {
    tool: "Alertmanager",
    target: named || "alertas",
    whole: false,
    findings: list(body.alerts).flatMap((alert) => {
      const labels = bag(alert.labels);
      const notes = bag(alert.annotations);
      const id = text(labels.alertname);
      const print = text(alert.fingerprint);
      if (!id || !print) return [];
      const over = text(alert.status) === "resolved";
      return [
        {
          key: keyOf("alert", print),
          title: line(notes.summary) || nameOf(id, line(labels.instance)),
          severity: severityOf(labels.severity),
          url: web(alert.generatorURL),
          detail: {
            id,
            text: text(notes.description, 2000),
            places: [text(labels.instance) || text(labels.job)].filter(Boolean),
          },
          ...(over ? { gone: "resolved" } : {}),
          at: when(over ? alert.endsAt : alert.startsAt),
        },
      ];
    }),
  };
}

/** An alert of GitHub: of Dependabot, or of the analysis of the code. */
export function readAlert(event: string, raw: unknown): Report | null {
  const body = bag(raw);
  const alert = bag(body.alert);
  const target = text(bag(body.repository).full_name);
  const number = text(alert.number);
  if (!number || !target) return null;
  const state = text(alert.state);
  const over = state && state !== "open" ? { gone: line(state, 40) } : {};
  const at = when(alert.updated_at) ?? when(alert.created_at);
  if (event === "dependabot_alert") {
    const advice = bag(alert.security_advisory);
    const hole = bag(alert.security_vulnerability);
    const dependency = bag(alert.dependency);
    const component = text(bag(dependency.package).name);
    const id = text(advice.cve_id) || text(advice.ghsa_id);
    return {
      tool: "Dependabot",
      target,
      whole: false,
      findings: [
        {
          key: keyOf("dependabot", number),
          title: nameOf(id, component),
          severity: severityOf(hole.severity ?? advice.severity),
          url: web(alert.html_url),
          detail: {
            id,
            text: text(advice.summary),
            component,
            version: text(hole.vulnerable_version_range),
            fixed: text(bag(hole.first_patched_version).identifier),
            places: [text(dependency.manifest_path)].filter(Boolean),
          },
          ...over,
          at,
        },
      ],
    };
  }
  if (event === "code_scanning_alert") {
    const rule = bag(alert.rule);
    const place = bag(bag(alert.most_recent_instance).location);
    return {
      tool: line(bag(alert.tool).name, 80) || "Code scanning",
      target,
      whole: false,
      findings: [
        {
          key: keyOf("code-scanning", number),
          title: line(rule.description) || text(rule.id),
          severity: severityOf(rule.security_severity_level ?? rule.severity),
          url: web(alert.html_url),
          detail: {
            id: text(rule.id),
            text: text(bag(bag(alert.most_recent_instance).message).text, 2000),
            places: [text(place.path)].filter(Boolean),
          },
          ...over,
          at,
        },
      ],
    };
  }
  return null;
}
