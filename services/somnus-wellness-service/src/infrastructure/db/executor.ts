import type { WellnessDb } from "./wellness-db.client.js";

/** The database or a transaction on it: what a repository runs its queries on. */
export type WellnessExecutor = Pick<WellnessDb, "select" | "insert" | "update" | "delete">;
