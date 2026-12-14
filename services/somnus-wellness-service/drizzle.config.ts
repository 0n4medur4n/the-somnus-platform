import { defineConfig } from "drizzle-kit";

/**
 * drizzle-kit for `somnus_wellness` (ADR 0034 §3): own schema, own migrations
 * folder, own history. Generation needs no database; the URL is the local one.
 */
export default defineConfig({
  dialect: "mysql",
  schema: "./src/infrastructure/db/schema/index.ts",
  out: "./drizzle",
  dbCredentials: {
    url:
      process.env["WELLNESS_DATABASE_URL"] ?? "mysql://root:rootpw@127.0.0.1:3306/somnus_wellness",
  },
});
