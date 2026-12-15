import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    swc.vite({
      module: { type: "es6" },
      jsc: {
        target: "es2022",
        parser: { syntax: "typescript", decorators: true, dynamicImport: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
        keepClassNames: true,
      },
    }),
  ],
  test: {
    globals: false,
    environment: "node",
    // Database-free suite. The integration tests (test/integration) need the
    // loopback MySQL container and run with their own config.
    include: [
      "test/unit/**/*.test.ts",
      "test/architecture/**/*.test.ts",
      "test/contract/**/*.test.ts",
    ],
    setupFiles: ["test/setup.ts"],
    testTimeout: 20_000,
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      // Everything under src counts, so a new file is measured the day it lands.
      // main.ts is the process bootstrap (exercised by the image's health check).
      // The database layer and the Mi Sueño module run against MySQL, so the
      // integration suite measures them, with the same thresholds.
      include: ["src/**/*.ts"],
      exclude: ["src/main.ts", "src/infrastructure/db/**", "src/modules/mi-sueno/**"],
      thresholds: {
        lines: 80,
        functions: 80,
        statements: 80,
        branches: 80,
        // ADR 0034 §7: the domain is held to 90 %.
        "src/domain/**/*.ts": {
          lines: 90,
          functions: 90,
          statements: 90,
          branches: 90,
        },
      },
    },
  },
});
