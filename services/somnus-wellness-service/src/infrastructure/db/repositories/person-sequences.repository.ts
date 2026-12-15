import { eq, sql } from "drizzle-orm";
import type { PersonScope } from "../../../domain/person-scope.js";
import type { WellnessExecutor } from "../executor.js";
import { personSequences } from "../schema/index.js";

/**
 * The per-person receive order (ADR 0036 §4). `lock` must run first in the
 * transaction: it creates the person's row if needed and holds its lock until
 * commit, so one person's writes apply one at a time. `nextPosition` then adds
 * 1 and returns the new value. No AUTO_INCREMENT and no clock.
 */
export class PersonSequencesRepository {
  constructor(private readonly db: WellnessExecutor) {}

  async lock(scope: PersonScope): Promise<number> {
    await this.db
      .insert(personSequences)
      .values({ userId: scope.userId, lastPosition: 0 })
      .onDuplicateKeyUpdate({ set: { userId: sql`${personSequences.userId}` } });
    const [row] = await this.db
      .select({ lastPosition: personSequences.lastPosition })
      .from(personSequences)
      .where(eq(personSequences.userId, scope.userId))
      .for("update");
    return row?.lastPosition ?? 0;
  }

  async nextPosition(scope: PersonScope): Promise<number> {
    await this.db
      .update(personSequences)
      .set({ lastPosition: sql`${personSequences.lastPosition} + 1` })
      .where(eq(personSequences.userId, scope.userId));
    return this.current(scope);
  }

  async current(scope: PersonScope): Promise<number> {
    const [row] = await this.db
      .select({ lastPosition: personSequences.lastPosition })
      .from(personSequences)
      .where(eq(personSequences.userId, scope.userId));
    return row?.lastPosition ?? 0;
  }
}
