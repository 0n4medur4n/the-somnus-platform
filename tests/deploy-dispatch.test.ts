import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

/**
 * The manual "Deploy & Promote" dispatch, run as a dry run.
 *
 * The real shell of two steps is lifted out of the real workflows and run with
 * stand-ins on PATH: `gcloud` records its arguments and answers like Cloud Run,
 * `git` fails if anything calls it, `sleep` returns at once. Nothing reaches
 * Google Cloud. The recorded `gcloud` calls are compared with a fixed list per
 * service, so a change to the image path, the region, the flags or the traffic
 * steps of any service shows up here.
 *
 * somnus-wellness-service (ADR 0034) is the sixth service. The five before it
 * are pinned literally below: their calls must stay exactly these.
 */

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/deploy.yml"), "utf8");
const environmentWorkflow = readFileSync(
  join(REPO_ROOT, ".github/workflows/deploy-environment.yml"),
  "utf8",
);

const TAG = "0123456789abcdef0123456789abcdef01234567";
const SLOW = { timeout: 120_000 };

/** The image each service deploys, written out in full, not derived. */
const IMAGES: Record<string, string> = {
  "somnus-edge-api": `europe-west3-docker.pkg.dev/the-somnus/somnus/somnus-edge-api:${TAG}`,
  "somnus-identity-service": `europe-west3-docker.pkg.dev/the-somnus/somnus/somnus-identity-service:${TAG}`,
  "somnus-worker": `europe-west3-docker.pkg.dev/the-somnus/somnus/somnus-worker:${TAG}`,
  "morpheo-service": `europe-west3-docker.pkg.dev/the-somnus/somnus/morpheo-service:${TAG}`,
  "somnus-report-service": `europe-west3-docker.pkg.dev/the-somnus/somnus/somnus-report-service:${TAG}`,
  "somnus-wellness-service": `europe-west3-docker.pkg.dev/the-somnus/somnus/somnus-wellness-service:${TAG}`,
};
const FIVE = [
  "somnus-edge-api",
  "somnus-identity-service",
  "somnus-worker",
  "morpheo-service",
  "somnus-report-service",
];
const SIX = [...FIVE, "somnus-wellness-service"];

/**
 * morpheo-service only: the start command deploy-environment.yml adds after
 * --quiet (commit 9e02e00), one argument each, as gcloud receives them. No other
 * service gets --command or --args.
 */
const MORPHEO_START = [
  "--command=/bin/sh",
  "--args=-c,/app/services/morpheo-service/.venv/bin/alembic upgrade head && exec /app/services/morpheo-service/.venv/bin/python -m morpheo.main",
];

/** The four calls a good deploy makes, in order. */
function expectedCalls(service: string): string[][] {
  const image = IMAGES[service];
  if (!image) throw new Error(`no image pinned for ${service}`);
  const revision = `${service}-00001-abc`;
  const where = ["--region", "europe-west3", "--project", "the-somnus"];
  return [
    [
      "run",
      "deploy",
      service,
      "--image",
      image,
      ...where,
      "--cpu-throttling",
      "--min-instances=0",
      "--no-traffic",
      "--format=value(status.latestCreatedRevisionName)",
      "--quiet",
      ...(service === "morpheo-service" ? MORPHEO_START : []),
    ],
    ["run", "revisions", "describe", revision, ...where, "--format=json"],
    [
      "run",
      "services",
      "describe",
      service,
      ...where,
      "--format=value(status.latestCreatedRevisionName)",
    ],
    ["run", "services", "update-traffic", service, ...where, "--to-latest", "--quiet"],
  ];
}

const directories: string[] = [];
afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

/** The `run: |` body of the step with this exact name, de-indented. */
function stepScript(yaml: string, stepName: string): string {
  const lines = yaml.split("\n");
  const at = lines.findIndex((line) => line.trim() === `- name: ${stepName}`);
  if (at === -1) {
    throw new Error(`step "${stepName}" not found. If it was renamed, update this test.`);
  }
  const run = lines.findIndex((line, index) => index > at && /^\s+run: \|\s*$/.test(line));
  const indent = (lines[run]?.match(/^ */)?.[0].length ?? 0) + 2;
  const body: string[] = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() !== "" && (line.match(/^ */)?.[0].length ?? 0) < indent) break;
    body.push(line.slice(indent));
  }
  return body.join("\n");
}

const detectScript = stepScript(workflow, "Detect changes");
const deployScript = stepScript(environmentWorkflow, "Deploy changed Cloud Run services");

describe("the extracted scripts are the workflows' own", () => {
  it("detect carries the dispatch checks, deploy carries the four gcloud steps", () => {
    expect(detectScript).toContain('if [ "$EVENT_NAME" = "workflow_dispatch" ]; then');
    expect(detectScript).toContain('services=("$INPUT_SERVICE")');
    expect(detectScript).toContain("GITHUB_OUTPUT");
    expect(deployScript).toContain("gcloud run deploy");
    expect(deployScript).toContain("gcloud run revisions describe");
    expect(deployScript).toContain("gcloud run services update-traffic");
  });
});

/** Stand-ins written once. Real jq is used when present (it is on CI). */
const stubs = (() => {
  const directory = mkdtempSync(join(tmpdir(), "somnus-dispatch-"));
  directories.push(directory);
  const write = (name: string, text: string) => {
    const path = join(directory, name);
    writeFileSync(path, text);
    chmodSync(path, 0o755);
  };

  write(
    "gcloud",
    [
      "#!/usr/bin/env bash",
      '{ for a in "$@"; do printf \'%s\\037\' "$a"; done; printf \'\\n\'; } >> "$GCLOUD_LOG"',
      'case "$1 $2 $3" in',
      `  "run deploy "*) echo "\${STUB_CREATED:-$3-00001-abc}" ;;`,
      '  "run revisions describe")',
      `    echo "{\\"status\\":{\\"conditions\\":[{\\"type\\":\\"Ready\\",\\"status\\":\\"\${STUB_READY:-True}\\"}]}}" ;;`,
      `  "run services describe") echo "\${STUB_LATEST:-$4-00001-abc}" ;;`,
      '  "run services update-traffic") ;;',
      '  *) echo "unexpected gcloud call: $*" >&2; exit 97 ;;',
      "esac",
      "",
    ].join("\n"),
  );
  write("git", '#!/usr/bin/env bash\necho "git must not run on a dispatch" >&2\nexit 98\n');
  write("sleep", "#!/usr/bin/env bash\nexit 0\n");

  const probe = spawnSync("bash", ["-c", "command -v jq"], { encoding: "utf8" });
  if (probe.status !== 0 || probe.stdout.trim() === "") {
    // Covers exactly the three jq calls these two steps make.
    writeFileSync(
      join(directory, "jq.mjs"),
      [
        'import { readFileSync } from "node:fs";',
        "const args = process.argv.slice(2);",
        'if (args[0] === "-cn" && args[1] === "$ARGS.positional" && args[2] === "--args") {',
        "  console.log(JSON.stringify(args.slice(3)));",
        '} else if (args[0] === "-r" && args[1] === ".[]") {',
        '  for (const v of JSON.parse(readFileSync(0, "utf8"))) console.log(v);',
        "} else if (",
        '  args[0] === "-r" &&',
        "  args[1] === '.status.conditions[] | select(.type==\"Ready\") | .status'",
        ") {",
        '  const doc = JSON.parse(readFileSync(0, "utf8"));',
        '  for (const c of doc.status.conditions) if (c.type === "Ready") console.log(c.status);',
        "} else {",
        '  console.error("jq stand-in: unsupported call " + JSON.stringify(args));',
        "  process.exit(96);",
        "}",
        "",
      ].join("\n"),
    );
    write("jq", '#!/usr/bin/env bash\nexec node "$(dirname "$0")/jq.mjs" "$@"\n');
  }
  return directory;
})();

type Run = { status: number | null; calls: string[][]; outputs: Map<string, string> };

function runScript(body: string, env: Record<string, string>): Run {
  const directory = mkdtempSync(join(tmpdir(), "somnus-dispatch-run-"));
  directories.push(directory);
  const scriptPath = join(directory, "step.sh");
  const logPath = join(directory, "gcloud.log");
  const outputPath = join(directory, "github_output");
  writeFileSync(logPath, "");
  writeFileSync(outputPath, "");
  // The stand-ins go first on PATH from inside bash, so a Windows PATH does not
  // have to be rewritten here and a real gcloud can never be reached.
  const prelude = [
    'STUBS="$(cygpath -u "$STUB_DIR" 2>/dev/null || printf "%s" "$STUB_DIR")"',
    'export PATH="$STUBS:$PATH"',
    'export GCLOUD_LOG="$(cygpath -u "$GCLOUD_LOG" 2>/dev/null || printf "%s" "$GCLOUD_LOG")"',
  ].join("\n");
  writeFileSync(scriptPath, `${prelude}\n${body}\n`);

  const result = spawnSync("bash", [scriptPath], {
    encoding: "utf8",
    env: {
      ...process.env,
      STUB_DIR: stubs,
      GCLOUD_LOG: logPath,
      GITHUB_OUTPUT: outputPath,
      ...env,
    },
  });

  const calls = readFileSync(logPath, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.split("\u001f").slice(0, -1));
  const outputs = new Map<string, string>();
  for (const line of readFileSync(outputPath, "utf8").split("\n")) {
    const index = line.indexOf("=");
    if (index > 0) outputs.set(line.slice(0, index), line.slice(index + 1));
  }
  return { status: result.status, calls, outputs };
}

function dispatchDetect(service: string, imageTag = "", environment = "dev"): Run {
  return runScript(detectScript, {
    EVENT_NAME: "workflow_dispatch",
    EVENT_BEFORE: "",
    HEAD_SHA: TAG,
    INPUT_SERVICE: service,
    INPUT_IMAGE_TAG: imageTag,
    INPUT_ENVIRONMENT: environment,
    ARTIFACTS_PROJECT_ID: "the-somnus",
  });
}

function deploy(services: string[], stub: Record<string, string> = {}): Run {
  return runScript(deployScript, {
    REGION: "europe-west3",
    AR_REPOSITORY: "somnus",
    AR_HOST: "europe-west3-docker.pkg.dev",
    AR_PROJECT: "the-somnus",
    IMAGE_TAG: TAG,
    SERVICES_JSON: JSON.stringify(services),
    TARGET_ENV: "dev",
    PROJECT_ID: "the-somnus",
    ...stub,
  });
}

describe("the service lists agree, and the sixth is wellness", () => {
  it("dispatch options, detect allowlist and deploy allowlist name the same six", () => {
    const options = workflow
      .slice(workflow.indexOf("        options:\n"), workflow.indexOf("      environment:\n"))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("- "))
      .map((line) => line.slice(2));
    const allowlist = (text: string) =>
      (text.match(/^\s+(somnus-edge-api\|[^)]*)\) ;;$/m)?.[1] ?? "").split("|");

    expect(options).toEqual(SIX);
    expect(allowlist(workflow)).toEqual(SIX);
    expect(allowlist(environmentWorkflow)).toEqual(SIX);
  });
});

describe("a manual dispatch selects exactly the named service", () => {
  it("each of the six, with no tag or with a full SHA, and nothing else", SLOW, () => {
    for (const service of SIX) {
      for (const tag of ["", TAG]) {
        const run = dispatchDetect(service, tag);
        expect(run.status, `${service} tag=${tag}`).toBe(0);
        expect(run.outputs.get("services"), service).toBe(JSON.stringify([service]));
        expect(run.outputs.get("marketing")).toBe("false");
        expect(run.outputs.get("app")).toBe("false");
        expect(run.outputs.get("admin")).toBe("false");
        expect(run.outputs.get("configured")).toBe("true");
        expect(run.calls).toEqual([]);
      }
    }
  });

  it("refuses an unknown service, a tag that is not hex, and any environment but dev", SLOW, () => {
    expect(dispatchDetect("somnus-wellness").status).not.toBe(0);
    expect(dispatchDetect("somnus-wellness-service;id").status).not.toBe(0);
    expect(dispatchDetect("somnus-wellness-service", "main").status).not.toBe(0);
    expect(dispatchDetect("somnus-wellness-service", "", "production").status).not.toBe(0);
  });
});

describe("the deploy step makes the same calls for every service", () => {
  it("the five existing services: exactly the pinned calls, unchanged", SLOW, () => {
    for (const service of FIVE) {
      const run = deploy([service]);
      expect(run.status, service).toBe(0);
      expect(run.calls, service).toEqual(expectedCalls(service));
    }
  });

  it("wellness: its own image, no traffic first, Ready, then 100 % with --to-latest", SLOW, () => {
    const run = deploy(["somnus-wellness-service"]);
    expect(run.status).toBe(0);
    expect(run.calls).toEqual(expectedCalls("somnus-wellness-service"));
  });

  it("a revision that never becomes Ready gets no traffic, wellness or not", SLOW, () => {
    for (const service of ["somnus-wellness-service", "somnus-edge-api"]) {
      const run = deploy([service], { STUB_READY: "False" });
      expect(run.status, service).not.toBe(0);
      expect(
        run.calls.some((call) => call[2] === "update-traffic"),
        service,
      ).toBe(false);
    }
  });

  it("a newer revision appearing first stops the traffic switch", SLOW, () => {
    const run = deploy(["somnus-wellness-service"], { STUB_LATEST: "someone-else-00002-xyz" });
    expect(run.status).not.toBe(0);
    expect(run.calls.some((call) => call[2] === "update-traffic")).toBe(false);
  });

  it("an unknown name makes no gcloud call at all", SLOW, () => {
    const run = deploy(["somnus-wellness"]);
    expect(run.status).not.toBe(0);
    expect(run.calls).toEqual([]);
  });
});

/**
 * What this PR must not move: triggers, permissions, the secrets and variables
 * read, and the tag handling. Each is compared with its exact current text.
 */
describe("triggers, permissions, secrets and tag handling are unchanged", () => {
  const block = (text: string, from: string, to: string) =>
    text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));

  it("deploy.yml triggers are a push to main and the manual dispatch, nothing more", () => {
    const on = block(workflow, "\non:\n", "\n    inputs:\n");
    expect(on).toBe("\non:\n  push:\n    branches: [main]\n  workflow_dispatch:");
    expect(environmentWorkflow).toContain("\non:\n  workflow_call:\n");
    expect(environmentWorkflow).not.toMatch(/^\s+(push|pull_request|schedule|workflow_dispatch):/m);
  });

  it("permissions stay contents: read and id-token: write", () => {
    const grants = (text: string) =>
      [...text.matchAll(/^\s+([a-z-]+): (read|write)\b/gm)].map((m) => `${m[1]}: ${m[2]}`);
    expect(grants(workflow)).toEqual([
      "contents: read",
      "id-token: write",
      "contents: read",
      "id-token: write",
    ]);
    expect(grants(environmentWorkflow)).toEqual(["contents: read", "id-token: write"]);
  });

  it("no secret or variable is read that was not read before", () => {
    const names = (text: string, kind: "secrets" | "vars") =>
      [
        ...new Set([...text.matchAll(new RegExp(`${kind}\\.([A-Z_]+)`, "g"))].map((m) => m[1])),
      ].sort();
    expect(names(workflow, "secrets")).toEqual([
      "BUILD_WIF_PROVIDER",
      "BUILD_WIF_SERVICE_ACCOUNT",
      "CLINICAL_DEPLOY_KEY",
    ]);
    expect(names(workflow, "vars")).toEqual(["ARTIFACTS_PROJECT_ID", "ARTIFACTS_REGION"]);
    expect(names(environmentWorkflow, "secrets")).toEqual(["WIF_PROVIDER", "WIF_SERVICE_ACCOUNT"]);
    expect(names(environmentWorkflow, "vars")).toEqual([
      "ADMIN_SITE_ID",
      "APP_SITE_ID",
      "ARTIFACTS_PROJECT_ID",
      "ARTIFACTS_REGION",
      "EDGE_API_URL",
      "FIREBASE_API_KEY",
      "FIREBASE_AUTH_DOMAIN",
      "FIREBASE_PROJECT_ID",
      "MARKETING_SITE_ID",
      "PROJECT_ID",
    ]);
  });

  it("no tag builds the selected ref; a tag skips the build and deploys that image", () => {
    expect(workflow).toContain(
      `    if: \${{ needs.detect.outputs.configured == 'true' && needs.detect.outputs.services != '[]' && (github.event_name != 'workflow_dispatch' || inputs.image_tag == '') }}`,
    );
    expect(workflow).toContain(
      `      image_tag: \${{ inputs.image_tag != '' && inputs.image_tag || github.sha }}`,
    );
    expect(workflow).toContain(
      `          image="\${AR_HOST}/\${AR_PROJECT}/\${AR_REPOSITORY}/\${SERVICE}:\${HEAD_SHA}"`,
    );
  });
});
