import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

/**
 * The MANUAL TiDB scratch check only (docs/runbooks/tidb-scratch-check.md).
 * No globalSetup (that one drops tables of the loopback database), no coverage,
 * one file, in order. The normal suites never include test/tidb-scratch/.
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
    include: ["test/tidb-scratch/wellness.scratch.test.ts"],
    setupFiles: ["test/setup.ts"],
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 180_000,
    hookTimeout: 180_000,
    retry: 0,
  },
});
