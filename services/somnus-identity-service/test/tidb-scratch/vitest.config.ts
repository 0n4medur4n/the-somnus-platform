import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

/**
 * The MANUAL TiDB scratch check, consent half (docs/runbooks/tidb-scratch-check.md).
 * No globalSetup (that one drops every table of the loopback databases), no
 * retries, no coverage, one file.
 */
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
    include: ["test/tidb-scratch/consent.scratch.test.ts"],
    setupFiles: ["test/setup.ts"],
    fileParallelism: false,
    testTimeout: 300_000,
    hookTimeout: 180_000,
    retry: 0,
  },
});
