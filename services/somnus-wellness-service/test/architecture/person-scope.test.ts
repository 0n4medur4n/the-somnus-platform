import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * ADR 0034 §4: every repository method takes a branded PersonScope as its
 * first parameter and uses it (`scope.userId`) in its body, so there is no
 * `findById` without a person. Read from the TypeScript syntax tree of every
 * file under src/infrastructure/db/repositories/, so a new repository is
 * covered without touching this file.
 *
 * One file is exempt, by name, and reported to the owner:
 * device-status.repository.ts, the anonymous "does this device still exist"
 * read of ADR 0035 §6, which has no person to scope by.
 */

const SERVICE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REPOSITORIES = join(SERVICE_ROOT, "src", "infrastructure", "db", "repositories");
const EXEMPT_FILES = new Set(["device-status.repository.ts"]);

type Finding = { method: string; problem: string };

export function unscopedMethods(fileName: string, source: string): Finding[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.ES2022, true);
  const findings: Finding[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node)) {
      const className = node.name?.text ?? "anonymous";
      for (const member of node.members) {
        if (!ts.isMethodDeclaration(member)) continue;
        const isPrivate = member.modifiers?.some(
          (m) =>
            m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword,
        );
        if (isPrivate || ts.isPrivateIdentifier(member.name)) continue;
        const method = `${className}.${member.name.getText(file)}`;
        const first = member.parameters[0];
        if (first?.type?.getText(file) !== "PersonScope") {
          findings.push({ method, problem: "first parameter is not PersonScope" });
          continue;
        }
        const scopeName = first.name.getText(file);
        if (!member.body?.getText(file).includes(`${scopeName}.userId`)) {
          findings.push({ method, problem: "never filters by the scope's userId" });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return findings;
}

const repositoryFiles = readdirSync(REPOSITORIES).filter((name) => name.endsWith(".ts"));

describe("every repository method takes a PersonScope (ADR 0034 §4)", () => {
  it("finds the repositories", () => {
    expect(repositoryFiles).toEqual(
      expect.arrayContaining([
        "devices.repository.ts",
        "erasure.repository.ts",
        "idempotency.repository.ts",
        "person-sequences.repository.ts",
      ]),
    );
  });

  it("no public method lacks a PersonScope, outside the one named exemption", () => {
    const findings = repositoryFiles
      .filter((name) => !EXEMPT_FILES.has(name))
      .flatMap((name) =>
        unscopedMethods(name, readFileSync(join(REPOSITORIES, name), "utf8")).map(
          (f) => `${name}: ${f.method}: ${f.problem}`,
        ),
      );
    expect(findings).toEqual([]);
  });

  it("the exemption is the anonymous device-status read and only that", () => {
    const source = readFileSync(join(REPOSITORIES, "device-status.repository.ts"), "utf8");
    expect(unscopedMethods("device-status.repository.ts", source).map((f) => f.method)).toEqual([
      "DeviceStatusRepository.secretHashOf",
    ]);
  });

  it("meta: an unscoped method, or a scope that is never used, is caught", () => {
    const fixture = `
      class Bad {
        constructor(private readonly db: unknown) {}
        async findById(id: string) { return id; }
        async ignoresScope(scope: PersonScope, id: string) { return id; }
        async fine(scope: PersonScope) { return scope.userId; }
        private helper(id: string) { return id; }
      }`;
    expect(unscopedMethods("fixture.ts", fixture)).toEqual([
      { method: "Bad.findById", problem: "first parameter is not PersonScope" },
      { method: "Bad.ignoresScope", problem: "never filters by the scope's userId" },
    ]);
  });
});
