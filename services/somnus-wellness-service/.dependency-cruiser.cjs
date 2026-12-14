/**
 * ADR 0034 §5 (the D1 wall) and test 5 and 6: the wellness service talks to
 * nobody. It imports no client for another service, no Pub/Sub or Cloud Tasks
 * publisher, no code of another service, and no language-model client.
 * Enforced by test/architecture/d1-wall.test.ts, which reads this file.
 *
 * Package patterns match both an installed package (resolved under
 * node_modules) and one that is not installed (left as its bare name), so
 * adding the import fails here before anyone adds the dependency.
 *
 * .cjs because dependency-cruiser's config loader expects CommonJS.
 */
const pkg = (names) => `(^|/node_modules/)(${names.join("|")})(/|$)`;

module.exports = {
  forbidden: [
    {
      name: "no-service-client",
      comment: "The wellness service calls no other service (ADR 0034 §3, §5).",
      severity: "error",
      from: { path: "^src/" },
      to: {
        path: [
          pkg(["@somnus/cloud-run-client", "google-auth-library"]),
          "(^|/)packages/cloud-run-client/",
        ],
      },
    },
    {
      name: "no-other-service-code",
      comment: "No import from another service's tree (ADR 0034 §5).",
      severity: "error",
      from: { path: "^src/" },
      to: { path: ["^\\.\\./(?!\\.\\./)", "(^|/)services/(?!somnus-wellness-service/)"] },
    },
    {
      name: "no-event-publisher",
      comment: "The wellness service publishes no event, task or Pub/Sub message (ADR 0034 §5).",
      severity: "error",
      from: { path: "^src/" },
      to: { path: pkg(["@google-cloud/pubsub", "@google-cloud/tasks", "@google-cloud/scheduler"]) },
    },
    {
      name: "no-ai-client",
      comment: "No AI in Mi Sueño (ADR 0034 §5, owner decision 2026-12-12).",
      severity: "error",
      from: { path: "^src/" },
      to: {
        path: pkg([
          "openai",
          "@anthropic-ai/[^/]+",
          "@google/genai",
          "@google/generative-ai",
          "@google-cloud/vertexai",
          "@google-cloud/aiplatform",
          "@mistralai/[^/]+",
          "cohere-ai",
          "langchain",
          "@langchain/[^/]+",
          "ollama",
          "ai",
          "@ai-sdk/[^/]+",
          "groq-sdk",
          "replicate",
          "@huggingface/[^/]+",
        ]),
      },
    },
  ],
  options: {
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
  },
};
