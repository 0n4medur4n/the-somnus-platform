import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, type Harness, openDatabase } from "./support/harness.js";

/** /health/ready checks the database: against the real loopback MySQL it is ready. */

let h: Harness;
let pool: Pool;

beforeAll(async () => {
  ({ pool } = await openDatabase());
  h = await buildApp({ testAccounts: undefined });
});

afterAll(async () => {
  await h.close();
  await pool.end();
});

describe("readiness with a database", () => {
  it("GET /health/ready answers ready", async () => {
    const response = await h.app.inject({ method: "GET", url: "/health/ready" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ready" });
  });
});
