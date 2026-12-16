#!/usr/bin/env node
/**
 * Threat-validation check (build plan §20 Checkpoint 13.1, "over-permissioned
 * service accounts"): scan every Terraform file and fail if any IAM binding grants
 * a primitive/basic role (owner/editor), a project-IAM-admin role that would let a
 * runtime service account escalate its own privileges, or a wildcard role.
 *
 * Runtime service accounts get only least-privilege roles (see
 * environments/dev/main.tf `baseline_roles` + per-service grants added as needed).
 * Run: `node scripts/check-terraform-least-privilege.mjs`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = "infrastructure/terraform";

const FORBIDDEN_ROLES = [
  "roles/owner",
  "roles/editor",
  "roles/resourcemanager.projectIamAdmin",
  "roles/iam.securityAdmin",
  "roles/iam.serviceAccountAdmin",
  "roles/iam.serviceAccountKeyAdmin",
];

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    if (name === ".terraform") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      files.push(...walk(path));
    } else if (name.endsWith(".tf")) {
      files.push(path);
    }
  }
  return files;
}

const violations = [];
for (const file of walk(ROOT)) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (line.startsWith("#") || line.startsWith("//")) return; // skip comments
    for (const role of FORBIDDEN_ROLES) {
      if (line.includes(`"${role}"`)) {
        violations.push(`${file}:${index + 1}  grants ${role}`);
      }
    }
    if (/"roles\/[^"]*\*[^"]*"/.test(line)) {
      violations.push(`${file}:${index + 1}  grants a wildcard role`);
    }
  });
}

// --- Mi Sueño: the wellness service (ADR 0034 tests 1 and 6, ADR 0035 test 13) ---
//
// Read from the dev root, where the service is declared. Each top-level block
// (resource, module, data) is cut out by brace matching, comment lines removed.
// A missing block is a failure too: renaming one must not switch a check off.

const DEV_ROOT = join(ROOT, "environments", "dev");

/** Top-level blocks of one file: { header, body } with comment lines dropped. */
function topLevelBlocks(text) {
  const lines = text.split("\n").filter((raw) => {
    const line = raw.trim();
    return !line.startsWith("#") && !line.startsWith("//");
  });
  const blocks = [];
  let current = null;
  let depth = 0;
  for (const line of lines) {
    if (current === null) {
      if (!/^(resource|module|data)\s+"/.test(line)) continue;
      current = { header: line.slice(0, line.indexOf("{")).trim(), body: [] };
      depth = 0;
    }
    current.body.push(line);
    for (const ch of line) {
      if (ch === "{") depth += 1;
      if (ch === "}") depth -= 1;
    }
    if (depth === 0) {
      blocks.push({ header: current.header, body: current.body.join("\n") });
      current = null;
    }
  }
  return blocks;
}

const devBlocks = readdirSync(DEV_ROOT)
  .filter((name) => name.endsWith(".tf"))
  .flatMap((name) =>
    topLevelBlocks(readFileSync(join(DEV_ROOT, name), "utf8")).map((block) => ({
      ...block,
      file: join(DEV_ROOT, name),
    })),
  );

function devBlock(header) {
  const found = devBlocks.find((block) => block.header === header);
  if (found === undefined) violations.push(`${DEV_ROOT}: ${header} not found`);
  return found;
}

const WELLNESS_SA = "module.sa_wellness";
const WELLNESS_RUN = "module.run_wellness";

// Test 1: the invoker members are exactly {edge}, and the service is not public.
const iamWellness = devBlock('module "iam_wellness"');
if (iamWellness !== undefined) {
  const members = /invoker_members\s*=\s*\[([^\]]*)\]/.exec(iamWellness.body);
  const list =
    members === null
      ? []
      : members[1]
          .split(",")
          .map((m) => m.trim())
          .filter(Boolean);
  if (list.length !== 1 || list[0] !== "module.sa_edge_api.member") {
    violations.push(
      `${iamWellness.file}  iam_wellness invoker_members must be exactly [module.sa_edge_api.member], found [${list.join(", ")}]`,
    );
  }
}
const runWellness = devBlock('module "run_wellness"');
if (runWellness !== undefined && !/^\s*public\s*=\s*false\s*$/m.test(runWellness.body)) {
  violations.push(`${runWellness.file}  run_wellness must declare public = false`);
}
// No other binding may grant run.invoker on the wellness service.
for (const block of devBlocks) {
  if (block === iamWellness) continue;
  const onWellness =
    block.body.includes(WELLNESS_RUN) || block.body.includes('"somnus-wellness-service"');
  if (onWellness && block.body.includes('"roles/run.invoker"')) {
    violations.push(`${block.file}  ${block.header} grants run.invoker on the wellness service`);
  }
}

// Test 1 (scope): the wellness account holds the baseline roles and nothing more
// at project level.
const saWellness = devBlock('module "sa_wellness"');
if (
  saWellness !== undefined &&
  !/^\s*project_roles\s*=\s*local\.baseline_roles\s*$/m.test(saWellness.body)
) {
  violations.push(`${saWellness.file}  sa_wellness project_roles must be local.baseline_roles`);
}

// ADR 0034 test 6 (no AI) and ADR 0035 test 13 (no Cloud Storage role): nothing
// that names the wellness account or service may mention an AI key or service,
// or a bucket or storage role.
const FORBIDDEN_FOR_WELLNESS = [
  [/openai/i, "an AI secret"],
  [/aiplatform/i, "Vertex AI"],
  [/storage/i, "a Cloud Storage grant"],
  [/bucket/i, "a bucket"],
];
for (const block of devBlocks) {
  const isWellnessService = block === runWellness;
  if (!isWellnessService && !block.body.includes(WELLNESS_SA)) continue;
  for (const [pattern, what] of FORBIDDEN_FOR_WELLNESS) {
    if (pattern.test(block.body)) {
      violations.push(`${block.file}  ${block.header} gives the wellness service ${what}`);
    }
  }
}

if (violations.length > 0) {
  console.error("FAIL: over-permissioned IAM role(s) found in Terraform:");
  for (const v of violations) console.error("  " + v);
  process.exit(1);
}
console.log(
  "OK: no owner/editor/IAM-admin/wildcard roles granted anywhere in infrastructure/terraform.\n" +
    "OK: wellness is invoked by the edge alone, holds the baseline roles only, and has no AI or Cloud Storage access.",
);
