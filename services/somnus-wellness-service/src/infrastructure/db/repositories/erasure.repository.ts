import { eq, getTableColumns, is } from "drizzle-orm";
import { MySqlTable } from "drizzle-orm/mysql-core";
import type { PersonScope } from "../../../domain/person-scope.js";
import type { WellnessExecutor } from "../executor.js";
import * as schema from "../schema/index.js";

/**
 * Every table of the wellness schema, read from the schema module itself, so a
 * table added there is erased without another list to keep (ADR 0035 §6, test
 * 9). A table without `user_id` cannot be erased per person and fails here, at
 * load, instead of being skipped.
 */
export const WELLNESS_TABLES: ReadonlyArray<MySqlTable> = (
  Object.values(schema) as unknown[]
).filter((value): value is MySqlTable => is(value, MySqlTable));

for (const table of WELLNESS_TABLES) {
  if (!("userId" in getTableColumns(table))) {
    throw new Error("every wellness table must carry user_id");
  }
}

/** Erases the person from every table. Run it inside one transaction. */
export class ErasureRepository {
  constructor(private readonly db: WellnessExecutor) {}

  async eraseAll(scope: PersonScope): Promise<void> {
    for (const table of WELLNESS_TABLES) {
      const { userId } = getTableColumns(table) as { userId: (typeof schema.devices)["userId"] };
      await this.db.delete(table).where(eq(userId, scope.userId));
    }
  }
}
