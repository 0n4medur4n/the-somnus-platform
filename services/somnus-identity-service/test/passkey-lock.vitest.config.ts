import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

/**
 * No globalSetup: that setup drops every table in somnus_identity.
 * This file is the only one here, and it refuses any other database name.
 */
export default defineConfig({
  plugins: [
    swc.vite({
      module: { type: "es6" },
      jsc: {
        target: "es2022",
        parser: { syntax: "typescript", decorators: true },
      },
    }),
  ],
  test: {
    environment: "node",
    include: ["test/passkey-lock.smoke.test.ts"],
    env: { PASSKEY_LOCK_TEST: "1" },
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
